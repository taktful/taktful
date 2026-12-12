// Marks, places and the place check (§7): where the bound targets
// stand after a step, and the rewind's check of it: kept targets out of the
// page or made again, caches of detached rows, plain-object targets, shadow
// roots, update() results holding element refs, targets outside the stage
// and its ancestors.
import { type Animation, fromTo, par, timeline, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import type { TempoProbe } from '../src/tempo.ts';
import { hosts } from './support/harness.ts';
import { resetCounts } from './support/onair.ts';
import {
  at,
  cachedRows,
  compare,
  counts,
  type Data,
  exportOf,
  keptRefs,
  keyedRowsR3,
  lastDetached,
  liveEqualsExport,
  log,
  lru1,
  type O,
  r3Schedule,
  refsSchedule,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load. One
// that takes 3 to 3.5 s alone ran past 60 s in a full run at a load average
// of 15 to 31, when a worker can stall for seconds. The limit only catches
// a hang, so it leaves room (item 209).
vi.setConfig({ testTimeout: 240_000 });

/** Plain objects keyed by letter, dropped when the letter goes; the render shows them. */
const objects: O['hooks'] = (box) => {
  const bars = new Map<string, { v: number }>();
  const order = (data: Data) => [...new Set(data.text.split(''))].sort();
  return {
    render(data: Data) {
      const letters = order(data);
      for (const k of [...bars.keys()])
        if (!letters.includes(k)) bars.delete(k);
      for (const k of letters) if (!bars.has(k)) bars.set(k, { v: 0 });
      box.dataset.bars = letters.map((k) => `${k}${bars.get(k)!.v}`).join(',');
      box.dataset.n = String(data.text.length);
    },
    take: (_step: number, data: Data) =>
      fromTo(
        order(data).map((k) => bars.get(k)!),
        { v: 0 },
        { v: 1, duration: 100, ease: 'linear' }
      ),
    update: (prev: Data, next: Data) => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () => {
        const fresh = order(next)
          .filter((k) => !order(prev).includes(k))
          .map((k) => bars.get(k)!);
        return fresh.length
          ? fromTo(fresh, { v: 0 }, { v: 2, duration: 100, ease: 'linear' })
          : fromTo(
              box,
              { y: 10 },
              { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
            );
      },
    }),
  };
};

/** The frame of every seek in `seeks` against the build from the load. */
async function forwardTrace(
  hooks: O['hooks'],
  schedule: ScheduledAction[],
  seeks: number[],
  mode: 'watch' | 'check' | undefined
) {
  resetCounts();
  const drops: unknown[] = [];
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const g = await exportOf({ hooks }, schedule, mode, drops, entered);
  const ref = await exportOf({ hooks }, schedule, 'load');
  const bad: string[] = [];
  for (const t of seeks) {
    const got = await g(t);
    const want = await ref(t);
    if (got !== want) bad.push(`${t}: ${got} where ${want}`);
  }
  return { bad, drops, entered, counts: { ...counts() } };
}

// On-air review round 3 (Opus): four bound rows in one list; a render moves
// the row its data names to the end (state the render does not rebuild:
// where the others stand follows the history). The place check must see
// the rewound render leave the rows in another order than the marking
// history had them. It reads each row's position in one pass over the
// list: a position already read in the pass must be found again (with -1
// for it, the check sees r3 r2 r0 r1 and draws them so).
test('rows a render reorders by history, updates k0 k1 k2 k0, seek 450 then 250: the rewind to U2 misses and draws the reference', async () => {
  const options: O = {
    hooks: (box) => {
      const list = document.createElement('div');
      const rows = [0, 1, 2, 3].map((i) => {
        const r = document.createElement('i');
        r.id = `r${i}`;
        list.append(r);
        return r;
      });
      box.append(list);
      return {
        hold: () => undefined,
        render(data: { text: string }) {
          const m = /^k(\d)$/.exec(data.text);
          if (m) list.append(rows[Number(m[1])]!);
          else list.append(...rows);
        },
        take: () =>
          par(
            ...rows.map((r) =>
              fromTo(r, { opacity: 0 }, { opacity: 1, duration: 1 })
            )
          ),
        update: () => ({ in: () => undefined }),
      } as never;
    },
  };
  const schedule = [at(5, 'playAction')];
  ['k0', 'k1', 'k2', 'k0'].forEach((text, i) =>
    schedule.push(at(100 + 100 * i, 'updateAction', { data: { text } }))
  );
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const seek = await exportOf(options, schedule, undefined, [], entered);
  const ref = await exportOf(options, schedule, 'load');
  expect(await seek(450)).toBe(await ref(450));
  entered.length = 0;
  const got = await seek(250);
  expect(entered).toContainEqual(
    expect.objectContaining({ how: 'missed', cause: 'at' })
  );
  expect(got).toBe(await ref(250));
  expect(got).toMatch(/r2.*r3.*r0.*r1/s);
  for (const h of hosts.splice(0)) h.remove();
});

// ------------------------------------------------- the moot's probes (r1)
//
// The design review's first round's probes of marks and places,
// as regression tests; Fable's F3 is in onair-rewind.test.ts. Each ends
// with every frame equal to the frame of a build from the load, and no
// drop; where export misses a rewind, the miss is counted. Sol's shared
// hand-off is a contract break (§7): the test mode names it.

// Fable, round 1, F1.
describe('a kept target out of the page before the rewind render', () => {
  const schedule = [
    at(0, 'updateAction', { data: { text: 'ABC' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'ABCC' } }),
    at(2000, 'updateAction', { data: { text: 'AB' } }),
    at(3000, 'updateAction', { data: { text: 'ABB' } }),
  ];
  test('the render reads the rows: 3500, then 1500 rewinds and reads 0.5 on C', async () => {
    const r = await compare(
      { hooks: cachedRows(true) },
      schedule,
      [3500, 1500, 2500, 1500, 500]
    );
    log('F1 reads', JSON.stringify(r.counts));
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
  });
  test('a first seek at 1500', async () => {
    await compare({ hooks: cachedRows(true) }, schedule, [1500]);
  });
  test('the render does not read', async () => {
    await compare(
      { hooks: cachedRows(false) },
      schedule,
      [3500, 1500, 2500, 1500, 500]
    );
  });
  test('live equals export, forward export at 2020 included', async () => {
    await liveEqualsExport(
      [
        [5, (g) => g.updateAction({ data: { text: 'ABC' } })],
        [55, (g) => g.playAction({})],
        [1005, (g) => g.updateAction({ data: { text: 'ABCC' } })],
        [2005, (g) => g.updateAction({ data: { text: 'AB' } })],
        [3005, (g) => g.updateAction({ data: { text: 'ABB' } })],
      ],
      3600,
      { hooks: cachedRows(true) }
    );
  });
});

// Fable, round 1, F1.
describe('a kept target in the page again but asleep', () => {
  // The render first reads what the animations show on every row made so far.
  const hooks: O['hooks'] = (box) => {
    const rows = new Map<string, HTMLElement>();
    const order = (data: Data) => [...new Set(data.text.split(''))].sort();
    return {
      render(data: Data) {
        box.dataset.before = ['A', 'B', 'C']
          .map((k) => rows.get(k)?.style.opacity || 'none')
          .join(',');
        const letters = order(data);
        for (const [k, el] of rows) if (!letters.includes(k)) el.remove();
        for (const k of letters) {
          let el = rows.get(k);
          if (!el) {
            el = document.createElement('i');
            el.dataset.k = k;
            rows.set(k, el);
          }
          el.textContent = k;
        }
        box.replaceChildren(...letters.map((k) => rows.get(k)!));
        box.dataset.n = String(data.text.length);
      },
      take: (_step: number, data: Data) =>
        fromTo(
          order(data).map((k) => rows.get(k)!),
          { opacity: 0 },
          { opacity: 0.5, duration: 100, ease: 'linear' }
        ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };
  test('two stretches, a checking render between', async () => {
    const schedule = [
      at(0, 'updateAction', { data: { text: 'ABC' } }),
      at(50, 'playAction'),
      at(1000, 'updateAction', { data: { text: 'ABCC' } }),
      at(2000, 'updateAction', { data: { text: 'ABB' } }),
      at(3000, 'updateAction', { data: { text: 'AB' } }),
      at(4000, 'updateAction', { data: { text: 'ABCCC' } }),
      at(5000, 'updateAction', { data: { text: 'AB' } }),
      at(6000, 'updateAction', { data: { text: 'ABB' } }),
    ];
    const r = await compare({ hooks }, schedule, [500, 2700, 5500, 2700, 1500]);
    log('F1 asleep', JSON.stringify(r.counts));
  });
});

// Fable, round 1, F2.
describe('plain-object targets a render makes again', () => {
  const schedule = [
    at(0, 'updateAction', { data: { text: 'ABC' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'AB' } }),
    at(2000, 'updateAction', { data: { text: 'ABC' } }),
    at(3000, 'updateAction', { data: { text: 'ABCC' } }),
    at(4000, 'updateAction', { data: { text: 'AB' } }),
    at(5000, 'updateAction', { data: { text: 'ABC' } }),
  ];
  test('seeks back: no mark is taken over a target that is not a node', async () => {
    const r = await compare(
      { hooks: objects },
      schedule,
      [5500, 3500, 5500, 4500]
    );
    log('F2', JSON.stringify(r.counts));
    expect(r.counts.rewind ?? 0).toBe(0);
  });
  test('live equals export', async () => {
    await liveEqualsExport(
      [
        [5, (g) => g.updateAction({ data: { text: 'ABC' } })],
        [55, (g) => g.playAction({})],
        [1005, (g) => g.updateAction({ data: { text: 'AB' } })],
        [2005, (g) => g.updateAction({ data: { text: 'ABC' } })],
        [3005, (g) => g.updateAction({ data: { text: 'ABCC' } })],
        [4005, (g) => g.updateAction({ data: { text: 'AB' } })],
        [5005, (g) => g.updateAction({ data: { text: 'ABC' } })],
      ],
      5600,
      { hooks: objects }
    );
  });
});

// Opus, round 1, F2(a).
describe('a detached kept target, evicted and made again later', () => {
  /** Keyed rows kept detached in a cache; a '!' in the text evicts the detached ones. */
  const evicting: O['hooks'] = (box) => {
    const rows = new Map<string, HTMLElement>();
    const letters = (d: Data) =>
      [...new Set(d.text.replace(/!/g, '').split(''))].sort();
    return {
      render(data: Data) {
        const ls = letters(data);
        for (const [k, el] of rows) if (!ls.includes(k)) el.remove();
        if (data.text.includes('!'))
          for (const [k] of [...rows]) if (!ls.includes(k)) rows.delete(k);
        for (const k of ls) {
          let el = rows.get(k);
          if (!el) {
            el = document.createElement('i');
            el.dataset.k = k;
            rows.set(k, el);
          }
          el.textContent = k;
        }
        box.replaceChildren(...ls.map((k) => rows.get(k)!));
      },
      take: (_s: number, data: Data) =>
        fromTo(
          letters(data).map((k) => rows.get(k)!),
          { opacity: 0 },
          { opacity: 1, duration: 200, ease: 'linear' }
        ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'X' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'Y' } }),
    at(2000, 'updateAction', { data: { text: 'XY' } }),
    at(3000, 'updateAction', { data: { text: 'Y' } }),
    at(4000, 'updateAction', { data: { text: 'Y!' } }),
    at(5000, 'updateAction', { data: { text: 'XY' } }),
    at(6000, 'updateAction', { data: { text: 'Y' } }),
  ];
  test('6500, 1500, 2500: no mark while the bound row X is out of the page', async () => {
    const r = await compare({ hooks: evicting }, schedule, [6500, 1500, 2500]);
    log('Opus r1', JSON.stringify(r.counts));
    // Y's render at 1000 detaches the bound row X, which XY puts back at
    // 2000: Y's candidate is dead, so it does not count.
    expect(r.covered).toBeGreaterThan(2000);
    expect(r.candidates.filter((t) => t >= 1000 && t < 2000)).toEqual([]);
  });
  test('a first seek before the put-back, then back and on past it', async () => {
    const r = await compare(
      { hooks: evicting },
      schedule,
      [1500, 1200, 2500, 4500, 1500, 5500, 6500]
    );
    log('Opus r1 b', JSON.stringify(r.counts));
  });
});

// Opus, round 1c, F2(b).
describe('an update() result holding element refs', () => {
  const hooks: O['hooks'] = (box) => {
    const rows = new Map<string, HTMLElement>();
    const letters = (d: Data) => [...new Set(d.text.split(''))].sort();
    return {
      render(data: Data) {
        const ls = letters(data);
        for (const [k, el] of [...rows])
          if (!ls.includes(k)) {
            el.remove();
            rows.delete(k);
          }
        for (const k of ls) {
          if (!rows.has(k)) {
            const el = document.createElement('i');
            el.dataset.k = k;
            el.textContent = k;
            rows.set(k, el);
          }
        }
        box.replaceChildren(...ls.map((k) => rows.get(k)!));
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 200, ease: 'linear' }
        ),
      update: () => {
        // The rows shown before the render, read at the first half.
        const old = [...box.children] as HTMLElement[];
        return {
          out: () =>
            fromTo(
              box,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () =>
            fromTo(old, { x: -20 }, { x: 0, duration: 400, ease: 'linear' }),
        };
      },
    };
  };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'A' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'AB' } }),
    at(2000, 'updateAction', { data: { text: 'ABC' } }),
    at(3000, 'updateAction', { data: { text: 'A' } }),
    at(4000, 'updateAction', { data: { text: 'AB' } }),
  ];
  test('4500, then 2250: in() binds a row the rewound page does not have, a miss at the step', async () => {
    const r = await compare({ hooks }, schedule, [4500, 2250]);
    log('Opus r1c', JSON.stringify(r.counts), JSON.stringify(r.entered));
    expect(r.counts.missAt ?? 0).toBe(1);
  });
});

// Sol, round 1: the tests are numbered by its probes.
describe('an update() result shared by every update, shadow-root paths, and a plain-object target made again', () => {
  const schedule = [
    at(100, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'B' } }),
    at(2000, 'updateAction', { data: { text: 'C' } }),
    at(3000, 'updateAction', { data: { text: 'D' } }),
  ];
  test('1: one update() result shared by every update, out() leaving state for in(): the test mode names it in a forward build', async () => {
    const hooks: O['hooks'] = (box, g) => {
      let from = 0;
      const result = {
        out() {
          const text = (g.data as Data).text;
          from = text === 'B' ? 0.2 : text === 'C' ? 0.6 : 0.8;
          return fromTo(
            box,
            { opacity: 1 },
            { opacity: from, duration: 100, ease: 'linear' }
          );
        },
        in() {
          return fromTo(
            box,
            { opacity: from },
            { opacity: 1, duration: 400, ease: 'linear' }
          );
        },
      };
      return { update: () => result };
    };
    const g = await exportOf({ hooks }, schedule, 'check');
    // Forward only: the test mode's detour rewinds to B at C's update.
    const failure = await g.nrt.graphic.goToTime({ timestamp: 3400 });
    log('Sol 1, check:', JSON.stringify(failure));
    expect(failure.statusCode).not.toBe(200);
    expect(JSON.stringify(failure)).toMatch(
      /rewind to the update in place at 1100 ms/
    );
  });
  test('1, kept: the hand-off in the update() result of each update', async () => {
    const hooks: O['hooks'] = (box, g) => ({
      update: () => {
        let from = 0;
        return {
          out() {
            const text = (g.data as Data).text;
            from = text === 'B' ? 0.2 : text === 'C' ? 0.6 : 0.8;
            return fromTo(
              box,
              { opacity: 1 },
              { opacity: from, duration: 100, ease: 'linear' }
            );
          },
          in() {
            return fromTo(
              box,
              { opacity: from },
              { opacity: 1, duration: 400, ease: 'linear' }
            );
          },
        };
      },
    });
    const r = await compare({ hooks }, schedule, [3400, 1300, 2300, 1300]);
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
    await compare({ hooks }, schedule, [3400, 1300, 2300], 'check');
  });
  /**
   * Sol's graphic: a row kept while its key stays, made new when the key
   * changes, the old one parked in a hidden shadow root. `copies`: a new
   * row takes the opacity the original shows, and the loop starts from the
   * row's own inline opacity, which only a render that makes the row sets
   * (part 2 of the render contract: state a render keeps and a hook reads,
   * not rebuilt). Without it, the loop reads the original's (program state).
   */
  const parking =
    (copies: boolean): O['hooks'] =>
    (box) => {
      const visible = document.createElement('div');
      const parked = document.createElement('div');
      parked.style.display = 'none';
      box.append(visible, parked);
      const a = visible.attachShadow({ mode: 'open' });
      const b = parked.attachShadow({ mode: 'open' });
      const original = document.createElement('i');
      original.style.opacity = '0';
      original.textContent = 'A';
      let row = original;
      let key = 'A';
      return {
        render(data: Data) {
          box.firstElementChild!.textContent = data.text;
          const next =
            data.text === 'Hello' || data.text === 'B' ? 'A' : data.text;
          const made = next !== key;
          if (made) {
            row = document.createElement('i');
            key = next;
          }
          row.textContent = next;
          const shown = original.style.opacity;
          if (made && copies) row.style.opacity = shown;
          a.replaceChildren(row);
          if (row !== original) b.replaceChildren(original);
          else {
            const dummy = document.createElement('i');
            dummy.textContent = 'A';
            if (copies) dummy.style.opacity = shown;
            b.replaceChildren(dummy);
          }
        },
        update: () => ({}),
        whileOnAir: () =>
          fromTo(
            row,
            { opacity: Number((copies ? row : original).style.opacity) || 0 },
            { opacity: 1, duration: 1000, ease: 'linear', iterations: Infinity }
          ),
      };
    };
  const visibleOpacity = (g: { nrt: { box: HTMLDivElement } }) =>
    (
      (g.nrt.box.querySelector('div') as HTMLElement).shadowRoot!
        .firstElementChild as HTMLElement
    ).style.opacity;
  test('3: shadow-root paths: the original parked in another shadow root is a miss at the step', async () => {
    for (const copies of [false, true]) {
      resetCounts();
      const drops: unknown[] = [];
      const ref = await exportOf({ hooks: parking(copies) }, schedule, 'load');
      await ref(1300);
      const g = await exportOf(
        { hooks: parking(copies) },
        schedule,
        'watch',
        drops
      );
      await g(3400);
      await g(1300);
      const c = { ...counts() };
      log(
        `Sol 3, copies ${copies}:`,
        visibleOpacity(g),
        visibleOpacity(ref),
        JSON.stringify(c)
      );
      expect(c.missAt).toBe(1);
      expect(drops).toEqual([]);
      // Kept to the contract, the frame after the miss is the build's from
      // the load. Sol's own graphic breaks part 2, and the render the miss
      // ran left a row with another opacity.
      if (!copies) {
        expect(visibleOpacity(g)).toBe(visibleOpacity(ref));
        expect(g.nrt.styles()).toBe(ref.nrt.styles());
      } else expect(visibleOpacity(g)).not.toBe(visibleOpacity(ref));
    }
  });
  test('2: a plain-object target made again', async () => {
    const hooks: O['hooks'] = (box) => {
      let state = { x: 0 };
      let key = 'A';
      return {
        render(data: Data) {
          box.firstElementChild!.textContent = data.text;
          const next =
            data.text === 'Hello' || data.text === 'B' ? 'A' : data.text;
          if (next !== key) {
            state = { x: 0 };
            key = next;
          }
        },
        take: () =>
          fromTo(state, { x: 0 }, { x: 100, duration: 500, ease: 'linear' }),
        update: () => ({
          in() {
            const value = state.x / 100;
            return fromTo(
              box,
              { opacity: value },
              { opacity: value, duration: 100, ease: 'linear' }
            );
          },
        }),
      };
    };
    const r = await compare({ hooks }, schedule, [3400, 1300]);
    expect(r.counts.rewind ?? 0).toBe(0);
  });
});

// Astra, round 1.
describe('a kept target detached and put back by the render, which reads it', () => {
  const fixture: O['hooks'] = (box) => {
    const target = document.createElement('i');
    target.style.opacity = '0';
    const label = document.createElement('b');
    return {
      render(data: Data) {
        box.replaceChildren(
          ...(data.text === 'hidden' ? [label] : [target, label])
        );
        label.textContent =
          data.text === 'hidden' ? 'hidden' : target.style.opacity;
      },
      take: () =>
        fromTo(
          target,
          { opacity: 0 },
          { opacity: 1, duration: 10, ease: 'linear' }
        ),
      hold: () => 10000,
      update: () => ({ out: () => undefined, in: () => undefined }),
    };
  };
  const schedule = [
    at(50, 'playAction'),
    at(200, 'updateAction', { data: { text: 'visible' } }),
    at(400, 'updateAction', { data: { text: 'hidden' } }),
  ];
  test('a first seek, and a seek back', async () => {
    await compare({ hooks: fixture }, schedule, [300]);
    const r = await compare({ hooks: fixture }, schedule, [500, 300]);
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
  });
  test('an in() that refuses on what the render read: no false drop', async () => {
    const hooks: O['hooks'] = (box, g) => ({
      ...fixture!(box, g),
      update: (_prev: Data, next: Data) => ({
        out: () => undefined,
        in: () => {
          if (
            next.text === 'visible' &&
            box.querySelector('b')!.textContent === '0'
          )
            throw new UnsupportedError('render observed opacity zero');
          return undefined;
        },
      }),
    });
    await compare({ hooks }, schedule, [300]);
    await compare({ hooks }, schedule, [500, 300]);
  });
});

// ------------------------------------------------- the moot's probes (r2)
//
// Round 2's probes. A cache of detached rows in either direction (Opus, Fable):
// no mark while a bound target is out of the page right after its step, so
// every frame is the build's from the load. Reads through an update() result's
// element refs that the render replaces (Sol, Astra): a contract break, which
// the test mode names in a forward build; the same graphic deciding from its
// data is equal. A refusal in the rewound step before its place check is a
// miss, not a drop.

// Opus, round 2.
describe('an LRU of one detached row', () => {
  const schedule = [
    at(10, 'updateAction', { data: { text: 'A' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'B' } }),
    at(1500, 'updateAction', { data: { text: 'BC' } }),
    at(2000, 'updateAction', { data: { text: 'A' } }),
    at(3000, 'updateAction', { data: { text: 'AD' } }),
    at(4000, 'updateAction', { data: { text: 'ADE' } }),
  ];
  for (const seeks of [
    [1200, 2500],
    [1200, 2500, 3500],
    [1200, 4500],
    [1200, 1700, 2500],
    [1700, 2500],
    [1700, 1200, 2500],
  ]) {
    test(`seeks ${seeks.join(', ')}`, async () => {
      const r = await compare({ hooks: lru1 }, schedule, seeks);
      log('Opus r2 lru', seeks.join(','), JSON.stringify(r.counts));
      // No mark from 1000 to 2000: the bound row A is in the LRU, so the
      // candidates there are dead and do not count.
      expect(r.candidates.filter((t) => t >= 1000 && t < 2000)).toEqual([]);
    });
  }
  for (const seeks of [
    [2500],
    [4500],
    [1700, 1200, 2500],
    [4500, 1200, 2500],
  ]) {
    test(`the test mode, seeks ${seeks.join(', ')}`, async () => {
      await compare({ hooks: lru1 }, schedule, seeks, 'check');
    });
  }
  test('forward export every 20 ms, each mode', async () => {
    const fwd = [
      at(15, 'updateAction', { data: { text: 'A' } }),
      at(55, 'playAction'),
      at(1005, 'updateAction', { data: { text: 'B' } }),
      at(1505, 'updateAction', { data: { text: 'BC' } }),
      at(2005, 'updateAction', { data: { text: 'A' } }),
      at(3005, 'updateAction', { data: { text: 'AD' } }),
    ];
    const seeks = Array.from({ length: 181 }, (_, i) => i * 20);
    for (const mode of ['watch', undefined, 'check'] as const) {
      const r = await forwardTrace(lru1, fwd, seeks, mode);
      log('Opus r2 forward', mode, r.bad.length, JSON.stringify(r.counts));
      expect(r.bad).toEqual([]);
      expect(r.drops).toEqual([]);
    }
  });
  test('live equals export', async () => {
    await liveEqualsExport(
      [
        [15, (g) => g.updateAction({ data: { text: 'A' } })],
        [55, (g) => g.playAction({})],
        [1005, (g) => g.updateAction({ data: { text: 'B' } })],
        [1505, (g) => g.updateAction({ data: { text: 'BC' } })],
        [2005, (g) => g.updateAction({ data: { text: 'A' } })],
        [3005, (g) => g.updateAction({ data: { text: 'AD' } })],
      ],
      3600,
      { hooks: lru1 }
    );
  });
});

// Fable, round 2, P1.
describe('a cache of the last detached row', () => {
  const schedule = [
    at(0, 'updateAction', { data: { text: 'ABC' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'AB' } }),
    at(2000, 'updateAction', { data: { text: 'ABD' } }),
    at(3000, 'updateAction', { data: { text: 'ABDE' } }),
    at(4000, 'updateAction', { data: { text: 'ABDEE' } }),
    at(5000, 'updateAction', { data: { text: 'ABC' } }),
    at(6000, 'updateAction', { data: { text: 'ABCC' } }),
  ];
  for (const seeks of [
    [3500, 2500, 5500],
    [3500, 2500, 5500, 6500],
    [2500, 5500],
    [3500, 5500],
    [2500, 3500, 4500, 5500, 6500],
    [6500, 2500, 5500],
  ]) {
    test(`seeks ${seeks.join(', ')}`, async () => {
      const r = await compare({ hooks: lastDetached(1) }, schedule, seeks);
      log('Fable r2 P1', seeks.join(','), JSON.stringify(r.counts));
    });
  }
  test('the test mode, forward', async () => {
    const r = await compare(
      { hooks: lastDetached(1) },
      schedule,
      [500, 1500, 2500, 3500, 4500, 5500, 6500],
      'check'
    );
    log('Fable r2 P1 check', JSON.stringify(r.counts));
  });
  test('live equals export', async () => {
    await liveEqualsExport(
      [
        [5, (g) => g.updateAction({ data: { text: 'ABC' } })],
        [55, (g) => g.playAction({})],
        [1005, (g) => g.updateAction({ data: { text: 'AB' } })],
        [2005, (g) => g.updateAction({ data: { text: 'ABD' } })],
        [3005, (g) => g.updateAction({ data: { text: 'ABDE' } })],
        [4005, (g) => g.updateAction({ data: { text: 'ABDEE' } })],
        [5005, (g) => g.updateAction({ data: { text: 'ABC' } })],
        [6005, (g) => g.updateAction({ data: { text: 'ABCC' } })],
      ],
      6600,
      { hooks: lastDetached(1) }
    );
  });
});

// Fable, round 2, P1b (forward export) and P1c (the test mode).
describe('a cache of the last detached row: forward export and the test mode', () => {
  const schedule = [
    at(5, 'updateAction', { data: { text: 'ABC' } }),
    at(55, 'playAction'),
    at(1005, 'updateAction', { data: { text: 'AB' } }),
    at(2005, 'updateAction', { data: { text: 'ABD' } }),
    at(3005, 'updateAction', { data: { text: 'ABDE' } }),
    at(4005, 'updateAction', { data: { text: 'ABDEE' } }),
    at(5005, 'updateAction', { data: { text: 'ABC' } }),
    at(6005, 'updateAction', { data: { text: 'ABCC' } }),
  ];
  for (const [name, seeks] of [
    ['every 20 ms', Array.from({ length: 330 }, (_, i) => 20 + i * 20)],
    ['every 500 ms', Array.from({ length: 13 }, (_, i) => 500 + i * 500)],
    ['3500, 5500', [3500, 5500]],
    ['4500, 5500', [4500, 5500]],
    ['2500, 5500', [2500, 5500]],
    ['5500 first', [5500]],
    ['4900, 5500', [4900, 5500]],
  ] as const) {
    test(`forward export, ${name}, each mode`, async () => {
      for (const mode of ['watch', undefined, 'check'] as const) {
        const r = await forwardTrace(
          lastDetached(1),
          schedule,
          [...seeks],
          mode
        );
        log('Fable r2 P1b', name, mode, r.bad.length, JSON.stringify(r.counts));
        expect(r.bad).toEqual([]);
        expect(r.drops).toEqual([]);
      }
    });
  }
  for (const seeks of [
    [5500],
    [500, 1500, 2500, 3500, 4500, 5500, 6500],
    [6500],
  ]) {
    test(`the test mode, ${seeks.join(', ')}: names nothing, frames equal`, async () => {
      await compare({ hooks: lastDetached(1) }, schedule, seeks, 'check');
    });
  }
});

// Sol, round 2.
describe('an update() result keeps the rows; in() reads them', () => {
  test('1: a contract break: the test mode names it in a forward build to 4501', async () => {
    const g = await exportOf({ hooks: keptRefs() }, refsSchedule, 'check');
    const r = await g.nrt.graphic.goToTime({ timestamp: 4501 });
    log('Sol r2 1, check:', JSON.stringify(r));
    expect(r.statusCode).toBe(500);
    expect((r as { statusMessage: string }).statusMessage).toMatch(
      /reads an element kept from before the render/
    );
  });
  test('1, kept: deciding from the data, seeks 4501, 2251 and the test mode', async () => {
    const r = await compare(
      { hooks: keptRefs({ fromData: true }) },
      refsSchedule,
      [4501, 2251]
    );
    log('Sol r2 1 kept', JSON.stringify(r.counts), JSON.stringify(r.entered));
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
    await compare(
      { hooks: keptRefs({ fromData: true }) },
      refsSchedule,
      [4501, 2251],
      'check'
    );
  });
  test("2: a refusal in the rewound step with the bound targets in place: a drop (a contract break), the frame the build's from the load, and the test mode names it", async () => {
    resetCounts();
    const drops: unknown[] = [];
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const g = await exportOf(
      { hooks: keptRefs({ refuses: true }) },
      refsSchedule,
      'watch',
      drops,
      entered
    );
    await g(4501);
    const got = await g(2251);
    const ref = await (
      await exportOf(
        { hooks: keptRefs({ refuses: true }) },
        refsSchedule,
        'load'
      )
    )(2251);
    log(
      'Sol r2 2',
      JSON.stringify(counts()),
      drops.length,
      JSON.stringify(entered)
    );
    expect(got).toBe(ref);
    expect(drops.length).toBe(1);
    expect(counts().missRefused ?? 0).toBe(0);
    const c = await exportOf(
      { hooks: keptRefs({ refuses: true }) },
      refsSchedule,
      'check'
    );
    const r = await c.nrt.graphic.goToTime({ timestamp: 4501 });
    log('Sol r2 2, check:', JSON.stringify(r));
    expect((r as { statusMessage?: string }).statusMessage ?? '').toMatch(
      /was refused at that update with the bound targets where they stood/
    );
  });
  test('3: a read only on some updates: the test mode names it in a forward build to 4520', async () => {
    const schedule = refsSchedule.map((e) =>
      e.timestamp === 3001
        ? at(3001, 'updateAction', { data: { text: 'BCD' } })
        : e
    );
    const hooks = keptRefs({ reads: (next) => next.text === 'AB' });
    const g = await exportOf({ hooks }, schedule, 'check');
    const r = await g.nrt.graphic.goToTime({ timestamp: 4520 });
    log('Sol r2 3, check:', JSON.stringify(r), JSON.stringify(counts()));
    expect(r.statusCode).toBe(500);
    expect((r as { statusMessage: string }).statusMessage).toMatch(
      /reads an element kept from before the render/
    );
  });
});

// Astra, round 2.
describe('an update() result keeps the rows, by identity or for a refusal', () => {
  /** in() reads whether the rows it kept are in the page, and animates the box's x. */
  const astra =
    (o: { refuses?: boolean; fromData?: boolean } = {}): O['hooks'] =>
    (box) => {
      const base = keptRefs()!(box, undefined as never);
      const keys = (d: Data) => [...new Set(d.text)].sort();
      return {
        ...base,
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 200, ease: 'linear' }
          ),
        update: (prev: Data, next: Data) => {
          const old = [...box.children] as HTMLElement[];
          return {
            out: () =>
              fromTo(
                box,
                { y: 0 },
                { y: -10, duration: 100, ease: 'linear', fill: 'none' }
              ),
            in: () => {
              const kept = o.fromData
                ? keys(prev).every((k) => next.text.includes(k))
                : old.every((el) => el.isConnected);
              if (o.refuses) {
                if (next.text === 'ABC' && !kept)
                  throw new UnsupportedError('old row disconnected');
                return fromTo(
                  old,
                  { x: -20 },
                  { x: 0, duration: 400, ease: 'linear' }
                );
              }
              return fromTo(
                box,
                { x: 0 },
                { x: kept ? 100 : 200, duration: 400, ease: 'linear' }
              );
            },
          };
        },
      };
    };
  const schedule = [
    at(11, 'updateAction', { data: { text: 'A' } }),
    at(51, 'playAction'),
    at(1001, 'updateAction', { data: { text: 'AB' } }),
    at(2001, 'updateAction', { data: { text: 'ABC' } }),
    at(3001, 'updateAction', { data: { text: 'A' } }),
    at(4001, 'updateAction', { data: { text: 'AB' } }),
  ];
  test('identity: a contract break the test mode names in a forward build to 4501', async () => {
    const g = await exportOf({ hooks: astra() }, schedule, 'check');
    const r = await g.nrt.graphic.goToTime({ timestamp: 4501 });
    log('Astra r2, check:', JSON.stringify(r));
    expect(r.statusCode).toBe(500);
  });
  test('identity, kept: deciding from the data, seeks 4501, 2251 and the test mode', async () => {
    const r = await compare(
      { hooks: astra({ fromData: true }) },
      schedule,
      [4501, 2251]
    );
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
    await compare(
      { hooks: astra({ fromData: true }) },
      schedule,
      [4501, 2251],
      'check'
    );
  });
  // Round 3: a miss, since the checking renders dropped row A; with fix A
  // they no longer run.
  test('refusal: a first seek at 2251: a drop that proves the break, every bound target in its place; the test mode names the break in a forward build', async () => {
    resetCounts();
    const drops: unknown[] = [];
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const g = await exportOf(
      { hooks: astra({ refuses: true }) },
      schedule,
      'watch',
      drops,
      entered
    );
    const got = await g(2251);
    const ref = await (
      await exportOf({ hooks: astra({ refuses: true }) }, schedule, 'load')
    )(2251);
    log(
      'Astra r2 refusal',
      JSON.stringify(counts()),
      JSON.stringify(entered),
      drops.length
    );
    expect(got).toBe(ref);
    expect(drops.length).toBe(1);
    expect(counts().miss ?? 0).toBe(0);
    const c = await exportOf(
      { hooks: astra({ refuses: true }) },
      schedule,
      'check'
    );
    const answer = await c.nrt.graphic.goToTime({ timestamp: 4501 });
    log('Astra r2 refusal, check:', JSON.stringify(answer));
    expect((answer as { statusMessage?: string }).statusMessage ?? '').toMatch(
      /was refused at that update with the bound targets where they stood/
    );
  });
  test('refusal, kept: deciding from the data, a first seek at 2251 and seeks back', async () => {
    const r = await compare(
      { hooks: astra({ refuses: true, fromData: true }) },
      schedule,
      [2251, 4501, 2251]
    );
    log(
      'Astra r2 refusal kept',
      JSON.stringify(r.counts),
      JSON.stringify(r.entered)
    );
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
  });
});

// Opus, round 3 (finding 4).
describe('a cache kept hidden in the stage is page', () => {
  /**
   * Keyed rows; a row the data drops is parked in a hidden container inside
   * the stage, an LRU of 2 by park time. A wanted row comes from the page,
   * then the parking, else is made. The take fades the rows to 0.5.
   */
  const parked: O['hooks'] = (box) => {
    let live = new Map<string, HTMLElement>();
    const park = document.createElement('div');
    park.hidden = true;
    const lru: [string, HTMLElement][] = [];
    const letters = (d: Data) => [...new Set(d.text.split(''))].sort();
    return {
      render(data: Data) {
        const ls = letters(data);
        const next = new Map<string, HTMLElement>();
        for (const k of ls) {
          let el = live.get(k);
          if (!el) {
            const i = lru.findIndex(([kk]) => kk === k);
            if (i >= 0) el = lru.splice(i, 1)[0]![1];
          }
          if (!el) {
            el = document.createElement('i');
            el.dataset.k = k;
          }
          el.textContent = k;
          next.set(k, el);
        }
        for (const [k, el] of live) {
          if (next.has(k)) continue;
          lru.push([k, el]);
          while (lru.length > 2) lru.shift()![1].remove();
        }
        live = next;
        park.replaceChildren(
          ...[...lru].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, el]) => el)
        );
        box.replaceChildren(...ls.map((k) => next.get(k)!), park);
      },
      take: (_s: number, data: Data) =>
        fromTo(
          letters(data).map((k) => live.get(k)!),
          { opacity: 0 },
          { opacity: 0.5, duration: 100, ease: 'linear' }
        ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };
  const schedule = [
    at(10, 'updateAction', { data: { text: 'AB' } }),
    at(50, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'B' } }),
    at(1600, 'updateAction', { data: { text: 'BC' } }),
    at(1800, 'updateAction', { data: { text: 'B' } }),
    at(2000, 'updateAction', { data: { text: 'AB' } }),
    at(2500, 'updateAction', { data: { text: 'B' } }),
    at(2700, 'updateAction', { data: { text: 'BY' } }),
    at(3000, 'updateAction', { data: { text: 'B' } }),
  ];
  test('a contract break the mark rule cannot see; the test mode names it in a forward build to 3100', async () => {
    const g = await exportOf({ hooks: parked }, schedule, 'check');
    const r = await g.nrt.graphic.goToTime({ timestamp: 3100 });
    log('r3 parked, check:', JSON.stringify(r));
    expect(r.statusCode).toBe(500);
    expect((r as { statusMessage: string }).statusMessage).toMatch(
      /draws other than the build/
    );
  });
});

// Fable, round 3, S3 (finding 9).
describe('a bound target outside the stage', () => {
  /** Keyed rows that stay; the take and in() also animate a CSS variable on the host element. */
  const hostVar: O['hooks'] = (box, g) => {
    const host = (box.getRootNode() as ShadowRoot).host as
      HTMLElement | undefined;
    const outer =
      host ?? (g as unknown as { stage: HTMLElement }).stage.parentElement!;
    const base = keyedRowsR3()!(box, g);
    return {
      ...base,
      take: (s: number, data: Data) =>
        timeline()
          .add((base.take as (s: number, d: Data) => Animation)(s, data))
          .add(
            fromTo(
              outer,
              { '--glow': 0 },
              { '--glow': 1, duration: 100, ease: 'linear' }
            ),
            0
          ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            outer,
            { '--glow': 0.5 },
            { '--glow': 1, duration: 100, ease: 'linear' }
          ),
      }),
    };
  };
  test('an ancestor of the stage has a fixed place: its candidates are not dead, seeks back rewind', async () => {
    const r = await compare(
      { hooks: hostVar },
      r3Schedule,
      [5500, 3500, 2500, 4500]
    );
    log('r3 S3', JSON.stringify(r.counts), JSON.stringify(r.entered));
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.counts.rewind ?? 0).toBeGreaterThan(0);
    expect(r.counts.miss ?? 0).toBe(0);
  });
});

// Sol, round 3.
describe('keyed rows with caches of every size, shadow roots and result-bound targets, in three seek orders', () => {
  const rng = (seed: number) => () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  const keyed =
    (capacity: number, shadow: boolean, oldTargets: boolean): O['hooks'] =>
    (box) => {
      const roots = [
        document.createElement('section'),
        document.createElement('section'),
      ];
      box.replaceChildren(...roots);
      const parents = roots.map((r) =>
        shadow ? r.attachShadow({ mode: 'open' }) : r
      );
      let active = new Map<string, HTMLElement>();
      const cache = new Map<string, HTMLElement>();
      const keys = (d: Data) => [...new Set(d.text)].sort();
      return {
        render(d: Data) {
          const want = keys(d);
          const next = new Map<string, HTMLElement>();
          for (const k of want) {
            let el = active.get(k) ?? cache.get(k);
            cache.delete(k);
            if (!el) el = document.createElement('i');
            el.textContent = k;
            el.dataset.k = k;
            next.set(k, el);
          }
          for (const [k, el] of active)
            if (!next.has(k)) {
              el.remove();
              cache.set(k, el);
              while (cache.size > capacity)
                cache.delete(cache.keys().next().value!);
            }
          active = next;
          for (let i = 0; i < 2; i++)
            parents[i]!.replaceChildren(
              ...want
                .filter((_k, j) => (j + d.text.length) % 2 === i)
                .map((k) => next.get(k)!)
            );
        },
        take: (_s: number, d: Data) =>
          fromTo(
            [box, ...keys(d).map((k) => active.get(k)!)],
            { opacity: 0 },
            { opacity: 1, duration: 70, ease: 'linear' }
          ),
        update: () => {
          const old = [...active.values()];
          return {
            out: () =>
              fromTo(
                box,
                { y: 0 },
                { y: -10, duration: 30, ease: 'linear', fill: 'none' }
              ),
            in: () =>
              oldTargets
                ? fromTo(
                    old,
                    { x: -5 },
                    { x: 0, duration: 50, ease: 'linear', fill: 'none' }
                  )
                : fromTo(
                    [...active.values()],
                    { x: 10 },
                    { x: 0, duration: 50, ease: 'linear', fill: 'none' }
                  ),
          };
        },
        whileOnAir: () =>
          to(box, {
            scale: 1.1,
            duration: 200,
            iterations: Infinity,
            ease: 'linear',
          }),
      };
    };
  /** The stage as text, shadow trees included, declarations sorted. */
  const snapshot = (root: Node): string => {
    if (root.nodeType === 3) return JSON.stringify(root.textContent);
    const e = root as Element;
    if (!e.attributes) return [...root.childNodes].map(snapshot).join('');
    const attrs = [...e.attributes]
      .filter((a) => a.name !== 'style')
      .map((a) => [a.name, a.value])
      .sort();
    const styles = (e.getAttribute('style') ?? '')
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .sort();
    return JSON.stringify([
      e.tagName,
      attrs,
      styles,
      e.shadowRoot ? snapshot(e.shadowRoot) : null,
      [...e.childNodes].map(snapshot),
    ]);
  };
  for (const capacity of [0, 1, 2, 100])
    for (const shadow of [false, true])
      for (const oldTargets of [false, true]) {
        test(`capacity ${capacity}, shadow roots ${shadow}, in() binds the result's rows ${oldTargets}`, async () => {
          const rand = rng(109 + capacity);
          const schedule = [
            at(0, 'updateAction', { data: { text: 'AB' } }),
            at(40, 'playAction'),
          ];
          for (let i = 0; i < 18; i++) {
            const text = ['AB', 'ABC', 'AC', 'BC', 'ABCD', 'BCD'][
              Math.floor(rand() * 6)
            ]!;
            schedule.push(
              at(200 + i * 180, 'updateAction', {
                data: { text: text + 'A'.repeat(i % 3) },
              })
            );
          }
          const hooks = keyed(capacity, shadow, oldTargets);
          const r2 = rng(capacity + 17);
          const end = 3700;
          const times = [
            0,
            39,
            40,
            69,
            70,
            199,
            200,
            229,
            230,
            231,
            279,
            280,
            end,
            end + 500,
            ...Array.from({ length: 85 }, () => Math.floor(r2() * (end + 500))),
          ];
          let rewinds = 0;
          let misses = 0;
          for (const seeks of [
            times.slice().sort((a, b) => a - b),
            times.slice().sort((a, b) => b - a),
            times,
          ]) {
            const drops: unknown[] = [];
            const entered: NonNullable<TempoProbe['entered']>[] = [];
            const got = await exportOf(
              { hooks },
              schedule,
              'watch',
              drops,
              entered
            );
            const ref = await exportOf({ hooks }, schedule, 'load');
            for (const t of seeks) {
              await got(t);
              await ref(t);
              expect(snapshot(got.nrt.graphic.stage), `time ${t}`).toBe(
                snapshot(ref.nrt.graphic.stage)
              );
            }
            expect(drops).toEqual([]);
            rewinds += entered.filter((x) => x.how === 'rewind').length;
            const m = entered.filter((x) => x.how === 'missed').length;
            expect(m).toBeLessThanOrEqual(1);
            misses += m;
          }
          log(
            `r3 Sol capacity=${capacity} shadow=${shadow} oldTargets=${oldTargets}`,
            JSON.stringify({ rewinds, misses })
          );
        }, 60_000);
      }
});

// ------------------------------------- finding 3: bound ancestors sampled
// Opus, round 4 (finding 3).
describe('a read-sentence break that animates the host element', () => {
  const hostRead =
    (target: 'host' | 'box'): O['hooks'] =>
    (box, g) => {
      const outer =
        ((box.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ??
        (g as unknown as { stage: HTMLElement }).stage.parentElement!;
      const base = keyedRowsR3({ bindRows: false })!(box, g);
      return {
        ...base,
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 200, ease: 'linear' }
          ),
        update: () => {
          const old = [...box.children] as HTMLElement[];
          return {
            out: () =>
              fromTo(
                box,
                { y: 0 },
                { y: -10, duration: 100, ease: 'linear', fill: 'none' }
              ),
            in: () => {
              const kept = old.every((el) => el.isConnected);
              return target === 'host'
                ? fromTo(
                    outer,
                    { '--glow': 0 },
                    { '--glow': kept ? 1 : 2, duration: 400, ease: 'linear' }
                  )
                : fromTo(
                    box,
                    { x: 0 },
                    { x: kept ? 100 : 200, duration: 400, ease: 'linear' }
                  );
            },
          };
        },
      };
    };
  const schedule = [
    at(11, 'updateAction', { data: { text: 'A' } }),
    at(51, 'playAction'),
    at(1001, 'updateAction', { data: { text: 'AB' } }),
    at(2001, 'updateAction', { data: { text: 'ABC' } }),
    at(3001, 'updateAction', { data: { text: 'A' } }),
    at(4001, 'updateAction', { data: { text: 'AB' } }),
  ];
  for (const target of ['box', 'host'] as const) {
    // Round 4: the host's went unnamed.
    test(`${target}: the test mode names it in a forward build to 4501`, async () => {
      const c = await exportOf({ hooks: hostRead(target) }, schedule, 'check');
      const r = (await c.nrt.graphic.goToTime({ timestamp: 4501 })) as {
        statusCode: number;
        statusMessage?: string;
      };
      log('opus-r4 hostRead', target, JSON.stringify(r).slice(0, 200));
      expect(r.statusCode).toBe(500);
      expect(r.statusMessage).toMatch(/draws other than the build/);
    });
  }
});

// Fable, round 4, P3 (finding 3).
describe('what is written on a bound ancestor of the stage', () => {
  const outerOf = (box: HTMLElement, g: unknown) =>
    ((box.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ??
    (g as { stage: HTMLElement }).stage.parentElement!;
  const hostVar =
    (breaks: boolean, onBox = false): O['hooks'] =>
    (box, g) => {
      const outer = outerOf(box, g);
      const base = keyedRowsR3()!(box, g);
      // `breaks`: a counter in a closure no render rebuilds, shown only on
      // the host element (a break of the second part).
      let n = 0;
      return {
        ...base,
        take: (s: number, data: Data) =>
          timeline()
            .add((base.take as (s: number, d: Data) => Animation)(s, data))
            .add(
              fromTo(
                outer,
                { '--glow': 0 },
                { '--glow': 1, duration: 100, ease: 'linear' }
              ),
              0
            ),
        update: () => ({
          out: () =>
            fromTo(
              box,
              { y: 0 },
              { y: -10, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () =>
            fromTo(
              onBox ? box : outer,
              { '--glow': 0.5 },
              { '--glow': breaks ? 1 + ++n : 1, duration: 100, ease: 'linear' }
            ),
        }),
      };
    };
  test("kept: the host's animated value equals the build's from the load, in seeks back; rewinds", async () => {
    const seeks = [5500, 3500, 3150, 2500, 4500, 4150, 1150];
    const c = await compare({ hooks: hostVar(false) }, r3Schedule, seeks);
    log('r4 P3 kept', JSON.stringify(c.counts));
    expect(c.counts.rewind ?? 0).toBeGreaterThan(0);
    // The frames compared include the host's `--glow` (the harness's
    // ancestors): one of them, mid-animation.
    const g = await exportOf({ hooks: hostVar(false) }, r3Schedule, undefined);
    await g(5500);
    expect(await g(3150)).toMatch(/\^\d\{--glow: 0\.725\}/);
  });
  for (const onBox of [false, true]) {
    test(`a break of the second part shown only on the ${onBox ? 'box' : 'host element'}: the test mode names it`, async () => {
      const c = await exportOf(
        { hooks: hostVar(true, onBox) },
        r3Schedule,
        'check'
      );
      const statuses: number[] = [];
      for (const t of [2500, 5500, 9900]) {
        const r = (await c.nrt.graphic.goToTime({ timestamp: t })) as {
          statusCode: number;
          statusMessage?: string;
        };
        statuses.push(r.statusCode);
        if (r.statusCode !== 200) {
          log(
            'r4 P3 break named',
            onBox ? 'box' : 'host',
            t,
            r.statusMessage?.slice(0, 160)
          );
          // Since round 7 the comparison of the walk's samples with the
          // build's names the counter first: the walk left it higher.
          expect(r.statusMessage).toMatch(
            /draws other than the build|the planning walk's page differs from the build's/
          );
          break;
        }
      }
      expect(statuses).toContain(500);
    });
  }
});

// Astra, round 4 (finding 3).
describe('ancestor values compared, captures and loop controls', () => {
  const hooks: O['hooks'] = (box, g) => {
    const host = (g.stage.getRootNode() as ShadowRoot).host as HTMLElement;
    return {
      render(data: Data) {
        box.textContent = data.text;
      },
      take: () =>
        fromTo(
          host,
          { '--level': 0 },
          { '--level': 1, duration: 100, ease: 'linear' }
        ),
      update: () => ({
        out: () => to(host, { '--level': 0.3, duration: 100, ease: 'linear' }),
        in: () => to(host, { '--level': 0.8, duration: 300, ease: 'linear' }),
      }),
      whileOnAir: () =>
        fromTo(
          host,
          { '--loop': 0 },
          { '--loop': 1, duration: 700, iterations: Infinity, ease: 'linear' }
        ),
      takeout: () => to(host, { '--level': 0, duration: 100, ease: 'linear' }),
    };
  };
  test("live, first seeks, backwards, shuffled, check mode: the host's values in every frame", async () => {
    await liveEqualsExport(
      [
        [1, (g) => g.playAction({})],
        [201, (g) => g.updateAction({ data: { text: 'A' } })],
        [701, (g) => g.updateAction({ data: { text: 'B' } })],
        [1201, (g) => g.updateAction({ data: { text: 'C' } })],
        [1801, (g) => g.stopAction({})],
      ],
      2100,
      { hooks }
    );
    // The host's animated value is in the frames compared.
    const g = await exportOf(
      { hooks },
      [at(1, 'playAction'), at(201, 'updateAction', { data: { text: 'A' } })],
      undefined
    );
    expect(await g(451)).toMatch(
      /\^\d\{--level: 0\.[0-9]+; --loop: 0\.[0-9]+\}/
    );
  });
});
