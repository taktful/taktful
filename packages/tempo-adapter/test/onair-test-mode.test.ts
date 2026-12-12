// The test mode (`v_tempoCheckpoints: 'check'`, §7): its rewinds,
// what it names, the build from the load after a miss in one, and its
// budget.
import { fromTo, set } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import type { TempoProbe } from '../src/tempo.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { buildSteps, resetCounts } from './support/onair.ts';
import {
  at,
  counts,
  type Data,
  exportOf,
  keptRefs,
  log,
  type O,
  refsSchedule,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load. The
// same limit as onair-rewind's and onair-places's, where one that takes 3
// to 3.5 s alone ran past 60 s in a full run at a load average of 15 to 31.
// The limit only catches a hang, so it leaves room (item 209).
vi.setConfig({ testTimeout: 240_000 });

// On-air review round 3 (Fable): the build from the load after a miss
// retakes the marks before the rewound one, and carries their fingerprints
// over from the marks the rewind kept. Without that, the later long rewind
// to the period's first mark is skipped silently.
test("a miss in the test mode's rewind to U1 after U2, then U3 to U6: the long rewind to U0's mark is still made and charged", async () => {
  let shown = '';
  let missed = false;
  let phase: 'forward' | 'replay' | 'recovery' = 'forward';
  const labels = new WeakMap<object, string>();
  const rewinds: string[] = [];
  let charged = 0;
  const g = makeGraphic({
    renderType: 'non-realtime',
    hooks: (box) => {
      const rows = [0, 1].map(() => {
        const r = document.createElement('i');
        box.append(r);
        return r;
      });
      return {
        hold: () => undefined,
        render(data: { text: string }) {
          shown = data.text;
          box.querySelector('span')!.textContent = data.text;
        },
        update: (_prev: unknown, next: { text: string }) => ({
          in: () => {
            // U1's in() in the replay of the first rewind to its mark binds
            // the second row, where the marking history bound the first:
            // the bound targets stand elsewhere after the step, a miss.
            const row =
              next.text === 'U1' && phase === 'replay' && !missed
                ? ((missed = true), rows[1]!)
                : rows[0]!;
            return fromTo(row, { x: 10 }, { x: 0, duration: 100 });
          },
        }),
      } as never;
    },
    characteristics: {
      v_tempoCheckpoints: 'check',
      v_tempoProbe: (p: TempoProbe) => {
        if (p.testMode) charged = p.testMode.charged;
        const program = p.program;
        if (!program) return;
        const mark = program.mark.bind(program);
        program.mark = () => {
          const m = mark();
          // Taken before the update's render: named after the update.
          labels.set(
            m,
            shown === 'Hello' ? 'U0' : `U${Number(shown.slice(1)) + 1}`
          );
          return m;
        };
        const rewind = program.rewind.bind(program);
        program.rewind = (m: Parameters<typeof rewind>[0]) => {
          const label = labels.get(m) ?? '?';
          rewinds.push(missed ? `after the miss: ${label}` : label);
          if (label === 'U1' && !missed) phase = 'replay';
          return rewind(m);
        };
        const truncate = program.truncate.bind(program);
        program.truncate = (...a: Parameters<typeof truncate>) => {
          if (phase === 'replay') phase = 'recovery';
          return truncate(...a);
        };
      },
    },
  });
  hosts.push(g.host);
  try {
    expect(await g.loaded).toEqual({ statusCode: 200 });
    await g.graphic.setActionsSchedule({
      schedule: [
        at(55, 'playAction'),
        ...[0, 1, 2, 3, 4, 5, 6].map((i) =>
          at(1005 + 500 * i, 'updateAction', { data: { text: `U${i}` } })
        ),
      ],
    });
    expect(await g.graphic.goToTime({ timestamp: 4500 })).toEqual({
      statusCode: 200,
    });
    expect(missed).toBe(true);
    // The test mode rewinds to the mark before each update's, and, from
    // the fourth mark on, to the first mark once the distance doubled. The
    // build from the load after the miss retook U0's mark, with the
    // fingerprint the rewind kept: the long rewinds to it after U3 and U6
    // are made.
    expect(rewinds).toEqual([
      'U0',
      'U1',
      'after the miss: U2',
      'after the miss: U0',
      'after the miss: U3',
      'after the miss: U4',
      'after the miss: U5',
      'after the miss: U0',
    ]);
    // Each charged whole before it runs, with the build from the load after
    // the miss: without the long rewinds, 26.
    expect(charged).toBe(45);
  } finally {
    await g.graphic.dispose();
  }
});

// Fable, round 3, S2 (finding 8).
describe('the test mode names a throw in the rewound step', () => {
  // Where Sol's round 2 probe 2 refuses.
  test("an in() that throws where an in() over a row the update() result kept refuses: named as a refusal, the throw's message with it", async () => {
    const c = await exportOf(
      { hooks: keptRefs({ throws: true }) },
      refsSchedule,
      'check'
    );
    const r = await c.nrt.graphic.goToTime({ timestamp: 4501 });
    log('r3 S2, check:', JSON.stringify(r));
    expect(r.statusCode).toBe(500);
    expect((r as { statusMessage?: string }).statusMessage ?? '').toMatch(
      /was refused \(it threw: old row missing\) at that update with the bound targets where they stood/
    );
  });
});

// Astra, round 3 (finding 3).
describe("the test mode's cost", () => {
  const hooks: O['hooks'] = (box) => ({
    take: () => set(box, { opacity: 1 }),
    update: () => ({
      out: () => set(box, { opacity: 1 }),
      in: () => set(box, { opacity: 1 }),
    }),
    actions: { flash: () => set(box, { x: 1 }), nothing: () => undefined },
  });
  test('sparse marks: 512 actions between the first and second marks, then 31 marks; the replays stay within the budget', async () => {
    const schedule = [
      at(50, 'playAction'),
      at(100, 'updateAction', { data: { text: 'first' } }),
      ...Array.from({ length: 512 }, (_, i) =>
        at(200 + i, 'customAction', { id: 'flash', payload: null })
      ),
      ...Array.from({ length: 31 }, (_, i) =>
        at(1000 + 20 * i, 'updateAction', { data: { text: 'u' + i } })
      ),
    ];
    const load = await exportOf({ hooks }, schedule, 'load');
    resetCounts();
    const a = await load(2000);
    const baseline = { ...counts() };
    const checked = await exportOf({ hooks }, schedule, 'check');
    resetCounts();
    const b = await checked(2000);
    const checking = { ...counts() };
    log('r3 Astra sparse', JSON.stringify({ baseline, checking }));
    expect(b).toBe(a);
    // At least one longer rewind is made (to the first mark, across the
    // 512 actions): one-step rewinds alone would charge far fewer steps.
    expect(checking.charged).toBeGreaterThan(512);
    // The forward build, and at most 3 times its steps replayed.
    expect(buildSteps(checking)).toBeLessThanOrEqual(4 * buildSteps(baseline));
  });
  test('a growing tail: one mark, then actions, a seek after each; the end-of-seek checks replay a linear number of steps', async () => {
    const results: { n: number; baseline: number; checking: number }[] = [];
    for (const n of [32, 64, 128, 256]) {
      const schedule = [
        at(50, 'playAction'),
        at(100, 'updateAction', { data: { text: 'first' } }),
        ...Array.from({ length: n }, (_, i) =>
          at(200 + i, 'customAction', { id: 'flash', payload: null })
        ),
      ];
      const seeks = [100, ...Array.from({ length: n }, (_, i) => 200 + i)];
      const load = await exportOf({ hooks }, schedule, 'load');
      const checked = await exportOf({ hooks }, schedule, 'check');
      resetCounts();
      const wanted: string[] = [];
      for (const t of seeks) wanted.push(await load(t));
      const baseline = counts().step!;
      resetCounts();
      for (const [i, t] of seeks.entries())
        expect(await checked(t)).toBe(wanted[i]);
      results.push({ n, baseline, checking: counts().step! });
    }
    log('r3 Astra tail', JSON.stringify(results));
    for (const r of results)
      expect(r.checking).toBeLessThanOrEqual(4 * r.baseline);
    expect(results[3]!.checking / results[2]!.checking).toBeLessThan(2.5);
  });
});

// ----------------------------------------------------------- finding 7
// Astra, round 4 (finding 7).
describe('repeated misses in the test mode spend its credit', () => {
  test('a growing tail after a bound row is removed: misses, and at most five times the steps', async () => {
    const hooks: O['hooks'] = (box) => {
      let rows = new Map<string, HTMLElement>();
      return {
        render(d: Data) {
          const next = new Map<string, HTMLElement>();
          for (const k of [...new Set(d.text)]) {
            const el = rows.get(k) ?? document.createElement('i');
            el.textContent = k;
            next.set(k, el);
          }
          box.replaceChildren(...next.values());
          rows = next;
        },
        take: () => set(rows.get('B')!, { opacity: 1 }),
        update: (_p: Data, n: Data) => ({
          out: () => set(box, { x: 0 }),
          in: () =>
            n.text === 'AB'
              ? set(rows.get('B')!, { opacity: 1 })
              : set(box, { opacity: 1 }),
        }),
        actions: { flash: () => set(box, { x: 1 }), nothing: () => undefined },
      };
    };
    for (const n of [32, 64, 128, 256]) {
      const schedule = [
        at(10, 'updateAction', { data: { text: 'AB' } }),
        at(50, 'playAction'),
        at(100, 'updateAction', { data: { text: 'ABC' } }),
        at(150, 'updateAction', { data: { text: 'A' } }),
        ...Array.from({ length: n }, (_, i) =>
          at(200 + i, 'customAction', { id: 'flash', payload: null })
        ),
      ];
      const times = [100, 150, ...Array.from({ length: n }, (_, i) => 200 + i)];
      const load = await exportOf({ hooks }, schedule, 'load');
      resetCounts();
      const want: string[] = [];
      for (const t of times) want.push(await load(t));
      const base = { ...counts() };
      const reported: { replayed: number; skipped: number }[] = [];
      const check = await exportOf(
        {
          hooks,
          characteristics: {
            v_tempoProbe: (m: TempoProbe) =>
              m.testMode && reported.push(m.testMode),
          },
        },
        schedule,
        'check'
      );
      resetCounts();
      for (const [i, t] of times.entries())
        expect(await check(t)).toBe(want[i]);
      const got = { ...counts() };
      log(
        'Astra r4 budget misses',
        JSON.stringify({ n, base, got, reported: reported.at(-1) })
      );
      expect(buildSteps(got)).toBeLessThanOrEqual(5 * buildSteps(base));
      // The probe reports the rewinds the budget skipped (Fable, round 4).
      expect(reported.at(-1)!.skipped).toBe(got.skipped);
    }
  });
});

// ------------------------------------------------------------------------
// Sol's round 7 probes, as regression tests on Fable's round 5 harness: the
// walk's change cursor over repeated refused second halves (in(), a retake's
// take, render, prepare) with off-air changes and custom actions at the cut,
// every frame on three seek paths against a whole plan from the load, the
// plan's prefix against the whole plan's, and the test mode; live against
// export over the same refusals with a loop; the test mode names a closure
// counter that animates the stage itself (finding 7) as it names one on a
// child.

for (const rootTarget of [true, false]) {
  // Sol, round 7 (finding 7).
  test(`the test mode names a closure counter that animates the ${rootTarget ? 'stage itself' : 'child control'}`, async () => {
    const options: O = {
      hooks: (box, g) => {
        let n = 0;
        const target = rootTarget ? g.stage : box;
        return {
          update: () => {
            const end = ++n * 10;
            return {
              out: () =>
                fromTo(
                  target,
                  { x: 0 },
                  { x: 0, duration: 10, ease: 'linear' }
                ),
              in: () =>
                fromTo(
                  target,
                  { x: 0 },
                  { x: end, duration: 100, ease: 'linear' }
                ),
            };
          },
        };
      },
    };
    const schedule = [
      at(1, 'playAction'),
      at(601, 'updateAction', { data: { text: 'B' } }),
      at(1001, 'updateAction', { data: { text: 'C' } }),
    ];
    const drops: unknown[] = [];
    const g = await exportOf(options, schedule, 'check', drops);
    // The stage's own inline style is in the test mode's samples too
    // (finding 7): silent in round 7, named now, as on a child.
    const answer = await g.nrt.graphic.goToTime({ timestamp: 1150 });
    log(
      `SOL R7 ${rootTarget ? 'stage root' : 'child'} counter: ${answer.statusCode} ${String(answer.statusMessage).slice(0, 160)}`
    );
    expect(answer.statusCode).toBe(500);
    expect(answer.statusMessage).toMatch(/planning walk's page differs/);
  });
}
