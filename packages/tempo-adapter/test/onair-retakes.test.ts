// Refused retakes, plays and the cut after them (§7): the marks
// across a refused retake, the period after it, and the cut's resets.
import { fromTo, set } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import type { TempoProbe } from '../src/tempo.ts';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { seekAnswers } from './support/answers.ts';
import { resetCounts } from './support/onair.ts';
import {
  type Action,
  at,
  compare,
  counts,
  type Data,
  exportOf,
  liveEqualsExport,
  liveOf,
  log,
  mismatches,
  type Mode,
  type O,
  only,
  say,
  type Step,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load. The
// same limit as onair-rewind's and onair-places's, where one that takes 3
// to 3.5 s alone ran past 60 s in a full run at a load average of 15 to 31.
// The limit only catches a hang, so it leaves room (item 209).
vi.setConfig({ testTimeout: 240_000 });

async function runMode(
  options: O,
  schedule: ScheduledAction[],
  mode: Mode,
  seeks: number[],
  /** What each seek answers, from live's results (item 82); else 200. */
  answers?: (t: number, answer: unknown) => object
) {
  const drops: unknown[] = [];
  const entered: string[] = [];
  const hooks = options.hooks;
  resetCounts();
  const nrt = makeGraphic({
    ...options,
    hooks:
      mode === 'load'
        ? (((box: any, g: any, own: any) => ({
            ...(hooks as any)?.(box, g, own),
            checkpoints: false,
          })) as any)
        : hooks,
    renderType: 'non-realtime',
    characteristics: {
      ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
      ...(mode === 'check' ? { v_tempoCheckpoints: 'check' } : {}),
      v_tempoProbe: (made: TempoProbe) => {
        if (made.dropped) drops.push(made.dropped);
        if (made.entered)
          entered.push(`${made.entered.how}@${made.entered.at}`);
      },
    },
  });
  hosts.push(nrt.host);
  await nrt.loaded;
  await nrt.graphic.setActionsSchedule({ schedule });
  const out: (string | undefined)[] = [];
  const errors: string[] = [];
  for (const t of seeks) {
    const r: any = await nrt.graphic.goToTime({ timestamp: t });
    const want = answers ? answers(t, r) : { statusCode: 200 };
    if (JSON.stringify(r) !== JSON.stringify(want)) {
      errors.push(`${t}: ${r.statusCode} ${r.statusMessage}`);
      out.push(undefined);
    } else out.push(nrt.styles());
  }
  nrt.host.remove();
  return { out, errors, drops: drops.length, entered, counts: { ...counts() } };
}

/** Live against the four modes; and 'on', 'whole', 'check' against 'load'. */
async function probe(
  name: string,
  options: O,
  list: Step[],
  end: number,
  seekSets: number[][],
  forward = true
) {
  const schedule = list.map(([t, type, params]) => at(t, type, params));
  const live = await liveOf(options, list, end);
  const answers = seekAnswers(live.results, schedule);
  const sets = [...seekSets];
  if (forward) {
    const times: number[] = [];
    for (let t = 140; t <= end - 60; t += 100) times.push(t);
    sets.push(times);
  }
  const bad: string[] = [];
  let compared = 0;
  for (const seeks of sets) {
    const ref = await runMode(options, schedule, 'load', seeks, answers);
    for (const mode of ['load', 'on', 'whole', 'check'] as const) {
      const got =
        mode === 'load'
          ? ref
          : await runMode(options, schedule, mode, seeks, answers);
      const label = `${mode} [${seeks.length > 4 ? 'forward' : seeks.join(',')}]`;
      for (const e of got.errors) bad.push(`${label} ERROR ${e}`);
      if (got.drops) bad.push(`${label} ${got.drops} drops`);
      if ((got.counts.checkTaint ?? 0) > 0)
        bad.push(`${label} checkTaint ${got.counts.checkTaint}`);
      seeks.forEach((t, i) => {
        compared++;
        const g = got.out[i];
        if (g === undefined) return;
        if (g !== live.want(t))
          bad.push(`${label} @${t} LIVE≠ export ${g} | live ${live.want(t)}`);
        if (mode !== 'load' && ref.out[i] !== undefined && g !== ref.out[i])
          bad.push(`${label} @${t} LOAD≠ ${g} | load ${ref.out[i]}`);
      });
    }
  }
  say(
    `${name}: statuses ${live.statuses.join(',')}; ${compared} frames, ${bad.length} bad`
  );
  for (const b of bad.slice(0, 12)) say(`   ${b}`);
  for (const host of hosts.splice(0)) host.remove();
  return bad;
}

/** P5's graphic: the render writes what the animations show. */
const reading =
  (
    extra: (box: HTMLDivElement) => Record<string, unknown> = () => ({})
  ): O['hooks'] =>
  (box) => {
    const label = () => box.querySelector('span')!;
    return {
      prepare(data: Data) {
        if (data.text.includes('P')) throw new UnsupportedError('no P');
        return data.text;
      },
      render(data: Data) {
        if (data.text.includes('R')) throw new UnsupportedError('no R');
        label().textContent = data.text;
        // Sorted: the order of inline declarations follows the write
        // history, which no frame promises.
        const decls = (box.getAttribute('style') ?? '')
          .split(';')
          .map((d) => d.trim())
          .filter(Boolean)
          .sort()
          .join(';');
        label().dataset.w = `${decls || '-'}/${label().style.opacity || '-'}`;
      },
      take: (_step: number, data: Data) => {
        if (data.text.includes('T')) throw new UnsupportedError('no T');
        return fromTo(
          box,
          { opacity: 0, x: 0 },
          {
            opacity: 1,
            x: label().dataset.w === '-/-' ? 20 : 120,
            duration: 500,
            ease: 'linear',
          }
        );
      },
      hold: (() => undefined) as never,
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              out: next.text.includes('N')
                ? undefined
                : () =>
                    fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0.2, duration: 200, ease: 'linear' }
                    ),
              in: () => {
                if (next.text.includes('X')) throw new UnsupportedError('no X');
                return fromTo(
                  label(),
                  { opacity: 0.2 },
                  { opacity: 1, duration: 300, ease: 'linear' }
                );
              },
            }
          : undefined,
      ...extra(box),
    };
  };

const T = { text: 'AT', mode: 'b' };

const R = { text: 'AR', mode: 'b' };

const cases: [string, O, Step[], number, number[][]][] = [];

const eHooks: O['hooks'] = (box) => {
  const label = () => box.querySelector('span')!;
  return {
    take: (_s: number, data: Data) => {
      if (data.text.includes('T')) throw new UnsupportedError('no T');
      return fromTo(
        box,
        { opacity: 0 },
        { opacity: 1, duration: 300, ease: 'linear' }
      );
    },
    hold: (() => undefined) as never,
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            in: () => {
              if (next.text.includes('X')) throw new UnsupportedError('no X');
              return fromTo(
                label(),
                { y: 5 },
                { y: 0, duration: 200, ease: 'linear', fill: 'none' }
              );
            },
          }
        : undefined,
  };
};

// ------------------------------------------------------------------------
// Opus r8 A: the walk empties its program, and forgets its marks, at a
// retake's take that refuses (not a candidate finalize finds).
const hooksOf =
  (refuse: 'take' | 'render' | 'none'): O['hooks'] =>
  (box) => {
    const label = () => box.querySelector('span')!;
    return {
      render(data: Data) {
        if (refuse === 'render' && data.text.includes('T'))
          throw new UnsupportedError('no T');
        label().textContent = data.text;
      },
      take: (_step: number, data: Data) => {
        if (refuse === 'take' && data.text.includes('T'))
          throw new UnsupportedError('no T');
        return fromTo(
          box,
          { opacity: 0, x: 0 },
          { opacity: 1, x: 20, duration: 500, ease: 'linear' }
        );
      },
    };
  };

const scheduleA = (end: 'refused' | 'stop' | 'retake' | 'none') => {
  const s: ScheduledAction[] = [at(60, 'playAction')];
  for (let i = 1; i <= 20; i++)
    s.push(at(i * 1000, 'updateAction', { data: { text: `A${i}` } }));
  if (end === 'refused' || end === 'retake')
    s.push(
      at(22000, 'updateAction', {
        data: { text: end === 'refused' ? 'XT' : 'X', mode: 'b' },
      })
    );
  if (end === 'stop') s.push(at(22000, 'stopAction'));
  return s;
};

type D = { text: string; mode: string; hold: number };

type Event = [number, string, any?];

const atEvent = ([timestamp, type, params = {}]: Event) =>
  ({ timestamp, action: { type, params } }) as any;

// ------------------------------------------------------------------------
// The on-air checkpoint implementation's review, round 1, as
// regression tests: a thrown build step drops its unfinished mark (Sol); the
// stage watch's error in the step a rewind entered fails the seek and is
// never a miss (Astra).

describe('the cut after a refused retake resets once, in the walk and in a build (§7)', () => {
  for (const checkpoints of [true, false]) {
    test(`a retake whose take refuses: one reset() before the old data renders again, then the cut's own (checkpoints ${checkpoints ? 'on' : 'off'})`, async () => {
      // reset() calls by the time the program had reached, in the planning
      // walk (before the stretch is planned) and in the seek's build.
      let now = -Infinity;
      let planning = true;
      const walk: number[] = [];
      const build: number[] = [];
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: () =>
          ({
            hold: () => undefined,
            take: (_s: number, data: { text: string }) => {
              if (data.text === 'T') throw new UnsupportedError('no T');
              return fromTo(
                g.box,
                { opacity: 0 },
                { opacity: 1, duration: 300 }
              );
            },
            reset: () => void (planning ? walk : build).push(now),
            ...(checkpoints ? {} : { checkpoints: false }),
          }) as never,
        characteristics: {
          v_tempoProbe: (p: TempoProbe) => {
            // The build starts over at the load, where reset() runs before
            // the program's first reset (item 350).
            if (p.planned && planning) {
              planning = false;
              now = -Infinity;
            }
            const program = p.program;
            if (!program) return;
            const reset = program.reset.bind(program);
            program.reset = (options) => {
              now = options.at;
              return reset(options);
            };
          },
        },
      });
      hosts.push(g.host);
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(55, 'playAction'),
          // A new mode retakes; its take refuses T.
          at(1005, 'updateAction', { data: { text: 'T', mode: 'b' } }),
        ],
      });
      walk.length = 0;
      // Drawn, past the refused retake: its refusal (item 82).
      expect(await g.graphic.goToTime({ timestamp: 3000 })).toMatchObject({
        statusCode: 400,
      });
      const at1005 = (list: number[]) => list.filter((t) => t >= 1005).length;
      // The takeout's end, where the take would have run: the reset the
      // retake makes (the walk, in the refused take's segment; a build, at
      // the cut, whose plan leaves the take out), then the cut's own after
      // the old data renders again. A second reset before that render
      // would call reset() three times.
      expect(at1005(walk)).toBe(2);
      expect(at1005(build)).toBe(2);
    });
  }
});

// ------------------------------------------------------------------------
// taktful#148 item 346. Between a retake's takeout and its new data, live
// resets with graphic.data the new data, so export's reset does too: at the
// take, and at the cut when the take, or its render, refused.
describe("a retake's rest state is the new data's (item 346)", () => {
  /**
   * The box rests at 8px for the text B, at 0 otherwise, by `rest()` or by
   * `reset()`, which replaces it. A take there lasts 300 ms, not 600. A
   * refused B leaves the old data, rendered at the cut over B's rest state:
   * render() then notes where it finds the box, and the next take reads it.
   * (Item 350's tests, below, note it with B accepted.)
   */
  const hooks =
    (by: 'rest' | 'reset', refuse?: 'take' | 'render'): O['hooks'] =>
    (box, g) => {
      const label = () => box.querySelector('span')!;
      const refuseB = (hook: 'take' | 'render', data: Data) => {
        if (hook === refuse && data.text === 'B')
          throw new UnsupportedError('no B');
      };
      const x = () => (g.data.text === 'B' ? 8 : 0);
      return {
        hold: (() => undefined) as never,
        render(data: Data) {
          refuseB('render', data);
          label().textContent = data.text;
          if (refuse) label().dataset.seen = box.style.translate;
        },
        ...(by === 'rest'
          ? { rest: () => set(box, { x: x() }) }
          : { reset: () => void (box.style.translate = `${x()}px 0px`) }),
        take(_step: number, data: Data) {
          refuseB('take', data);
          const found = refuse ? label().dataset.seen : box.style.translate;
          return fromTo(
            box,
            { opacity: 0 },
            {
              opacity: 1,
              duration: found === '8px 0px' ? 300 : 600,
              ease: 'linear',
            }
          );
        },
      };
    };
  // The takeout ends, and the reset comes, at 1400.
  const retake: Action[] = [
    [10, (g) => g.playAction({})],
    [1000, (g) => g.updateAction({ data: { text: 'B', mode: 'b' } as never })],
  ];
  const at1400 = (frames: [number, string][]) =>
    frames.find(([t]) => t >= 1400)![1];

  for (const by of ['rest', 'reset'] as const) {
    for (const planning of ['default', 'whole']) {
      const characteristics =
        planning === 'whole' ? { v_tempoPlanning: 'whole' } : {};

      test(`${by}(), accepted, ${planning} planning`, async () => {
        const { frames } = await liveEqualsExport(
          // The stop comes after a take of 300 ms, during one of 600.
          [...retake, [1800, (g) => g.stopAction({})]],
          2400,
          { characteristics, hooks: hooks(by) }
        );
        expect(at1400(frames)).toContain('translate: 8px 0px');
      });

      for (const refuse of ['take', 'render'] as const) {
        test(`${by}(), its ${refuse} refused, ${planning} planning`, async () => {
          const { frames } = await liveEqualsExport(
            [
              ...retake,
              [2000, (g) => g.playAction({})],
              [2400, (g) => g.stopAction({})],
            ],
            3000,
            {
              characteristics,
              hooks: hooks(by, refuse),
              statuses: [200, 400, 200, 200],
              refusedAt: 1400,
            }
          );
          // At rest as the old data, which was rendered over B's rest state.
          expect(at1400(frames)).toContain('translate: 0px 0px');
          expect(at1400(frames)).toContain('data-seen=8px 0px');
        });
      }
    }
  }
});

// ------------------------------------------------------------------------
// taktful#148 item 350. A reset() hook's writes stay on the page: export runs
// the hook with the load data before it renders the load data again, as live
// does at load, so that render doesn't find what the hook wrote while
// planning or at an earlier seek.
describe("export's load render finds the load data's rest state (item 350)", () => {
  /**
   * reset() puts the box at 8px for the text B, at 0 otherwise; render()
   * notes where it finds it, and the take's length follows from the note.
   */
  const hooks: O['hooks'] = (box, g) => {
    const label = () => box.querySelector('span')!;
    return {
      hold: (() => undefined) as never,
      render(data: Data) {
        label().textContent = data.text;
        label().dataset.seen = box.style.translate;
      },
      reset() {
        box.style.translate = `${g.data.text === 'B' ? 8 : 0}px 0px`;
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          {
            opacity: 1,
            duration: label().dataset.seen === '8px 0px' ? 300 : 600,
            ease: 'linear',
          }
        ),
    };
  };
  const retake =
    (text: string, mode: string): Action[1] =>
    (g) =>
      g.updateAction({ data: { text, mode } as never });
  // The plan ends at B's rest state: the first seek finds it too.
  const toB: Action[] = [
    [10, (g) => g.playAction({})],
    [1000, retake('B', 'b')],
  ];
  // The plan ends at the load data's: only an earlier seek leaves B's.
  const toBAndBack: Action[] = [
    ...toB,
    [2400, retake('Hello', 'a')],
    [3600, (g) => g.stopAction({})],
  ];

  for (const planning of ['default', 'whole']) {
    const characteristics =
      planning === 'whole' ? { v_tempoPlanning: 'whole' } : {};

    for (const [name, actions, end] of [
      ['a retake to B', toB, 2200],
      ['a retake to B and one back', toBAndBack, 4200],
    ] as const) {
      test(`${name}, ${planning} planning`, async () => {
        const { frames } = await liveEqualsExport([...actions], end, {
          characteristics,
          hooks,
        });
        const seen = (from: number) => frames.find(([t]) => t >= from)![1];
        expect(seen(500)).toContain('data-seen=0px 0px');
        // B's render comes after B's reset, at 1400.
        expect(seen(1500)).toContain('data-seen=8px 0px');
      });
    }

    test(`the same frame whatever was sought before, ${planning} planning`, async () => {
      const seek = await exportOf(
        { characteristics, hooks },
        [
          at(10, 'playAction'),
          at(1000, 'updateAction', { data: { text: 'B', mode: 'b' } }),
          at(2400, 'updateAction', { data: { text: 'Hello', mode: 'a' } }),
          at(3600, 'stopAction'),
        ],
        undefined
      );
      const first = await seek(500);
      expect(first).toContain('data-seen=0px 0px');
      for (const before of [1500, 2900, 4100]) {
        await seek(before);
        expect(await seek(500), `500 after ${before}`).toBe(first);
      }
    });

    // render() may set or remove the key by its data. The hook that runs
    // before the load data's render is the one setup() returned, as live's.
    describe(`a key render() sets by its data, ${planning} planning`, () => {
      const toBWithEpoch: Action[1] = (g) =>
        g.updateAction({ data: { text: 'B', mode: 'b', epoch: 8 } as never });

      for (const [name, actions, end] of [
        [
          'a retake to B',
          [
            [10, (g) => g.playAction({})],
            [1000, toBWithEpoch],
            [2400, (g) => g.stopAction({})],
          ],
          3000,
        ],
        [
          'B off air',
          [
            [10, (g) => g.playAction({})],
            [700, (g) => g.stopAction({})],
            [1400, toBWithEpoch],
            [1500, (g) => g.playAction({})],
            [2500, (g) => g.stopAction({})],
          ],
          3100,
        ],
      ] as [string, Action[], number][]) {
        test(`set for B only, its hook reads what only B has: ${name}`, async () => {
          const { frames } = await liveEqualsExport(actions, end, {
            characteristics,
            hooks: (box, g, own) => ({
              hold: (() => undefined) as never,
              render(data: Data) {
                box.querySelector('span')!.textContent = data.text;
                box.style.translate = '';
                if (data.text === 'B') {
                  own!.reset = () => {
                    box.style.translate = `${g.data.epoch!.toFixed(0)}px 0px`;
                  };
                } else delete own!.reset;
              },
            }),
          });
          expect(frames.at(-1)![1]).toContain('translate: 8px 0px');
        });
      }

      for (const [name, actions, end] of [
        ['a retake to B', toB, 2200],
        ['a retake to B and one back', toBAndBack, 4200],
      ] as const) {
        test(`from setup(), removed for B: ${name}`, async () => {
          const { frames } = await liveEqualsExport([...actions], end, {
            characteristics,
            hooks: (box, g, own) => {
              const made = hooks(box, g)!;
              return {
                ...made,
                render(data: Data) {
                  const label = box.querySelector('span')!;
                  label.textContent = data.text;
                  label.dataset.seen = box.style.translate;
                  if (data.text === 'B') {
                    delete own!.reset;
                    box.style.translate = '';
                  } else own!.reset = made.reset;
                },
              };
            },
          });
          const seen = (from: number) => frames.find(([t]) => t >= from)![1];
          expect(seen(500)).toContain('data-seen=0px 0px');
          expect(seen(1500)).toContain('data-seen=8px 0px');
        });
      }
    });
  }
});

// ------------------------------------------------------------------------
// Opus's round 6 probes, as regression tests on Fable's round 5 harness: a
// refused second half, then an off-air change, which the walk skipped (A: in()
// refuses; A2: a retake's take refuses; finding 1). Every frame against a build
// from the load, no checking render while marks are held.

// Opus, round 6, A2 (finding 1).
describe('a retake whose take refuses, then an off-air change', () => {
  const hooks: O['hooks'] = (box) => ({
    render(data: Data) {
      const label = box.querySelector('span')!;
      label.textContent = data.text;
      label.dataset.w = box.style.opacity === '1' ? 'on' : 'off';
    },
    take: (_s: unknown, data: Data) => {
      if (data.text === 'BAD') throw new UnsupportedError('no BAD');
      return fromTo(
        box,
        { opacity: 0, x: 0 },
        {
          opacity: 1,
          x: box.querySelector('span')!.dataset.w === 'on' ? 100 : 20,
          duration: 500,
          ease: 'linear',
        }
      );
    },
  });
  const list: [number, string, object?][] = [
    [55, 'playAction'],
    [1005, 'updateAction', { data: { text: 'D' } }],
    [2005, 'updateAction', { data: { text: 'BAD', mode: 'b' } }],
    [4005, 'updateAction', { data: { text: 'Y', mode: 'a' } }],
    [4505, 'updateAction', { data: { text: 'D', mode: 'a' } }],
    [5005, 'playAction'],
    [6005, 'updateAction', { data: { text: 'E' } }],
  ];
  const schedule = list.map(([t, type, params]) => at(t, type, params));
  test('first seeks against the load', async () => {
    let bad = 0;
    for (const seeks of [[6505], [7000], [2000, 6505]]) {
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf({ hooks }, schedule, undefined, drops, entered);
      const got: string[] = [];
      for (const t of seeks) got.push(await g(t));
      const c = { ...counts() };
      const ref: string[] = [];
      for (const t of seeks)
        ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
      const line = `r6 A2 seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? 'equal' : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | ${JSON.stringify(c)} ${JSON.stringify(entered)} drops ${drops.length}`;
      log(line);
      if (got.join() !== ref.join()) bad++;
      expect(c.checkTaint ?? 0, 'checkTaint').toBe(0);
      expect(drops).toEqual([]);
    }
    expect(bad).toBe(0);
  });
});

// ------------------------------------------------------------------------
// Fable's round 7 probes, as regression tests on Fable's harness: what keeps
// the walk's program across resets, a mark without places among it (P1, finding
// 2); a retake whose take or render refuses, with a render that reads what the
// animations show (P3, finding 1); a retake to data the plan already knows the
// render or prepare refuses (P3b); every cut with such a render (P5). Live's
// next play after a cut prepares and renders again, and so does export (the
// planner's `again: 'prepared'`).

// ------------------------------------------------------------------------
// Fable, round 7, P3 (finding 1): a retake whose take or render refuses,
// with a render that reads what the animations show. Live resets before the
// refused take's render, then cuts (renders the old data, resets); the walk
// does the same; the plan leaves the take out, and a build performs the
// takeout and the cut, which now resets first. Then taken again with the
// data shown (no render), an update in place (an on-air candidate).
// Fable, round 7, P3 (finding 1).
describe('a retake whose take refuses, the render reads program state', () => {
  const hooksOf =
    (refuse: 'take' | 'render'): O['hooks'] =>
    (box) => {
      const label = () => box.querySelector('span')!;
      return {
        render(data: Data) {
          if (refuse === 'render' && data.text.includes('T'))
            throw new UnsupportedError('no T');
          label().textContent = data.text;
          label().dataset.w = box.style.opacity || '-';
        },
        take: (_step: number, data: Data) => {
          if (refuse === 'take' && data.text.includes('T'))
            throw new UnsupportedError('no T');
          return fromTo(
            box,
            { opacity: 0, x: 0 },
            {
              opacity: 1,
              x: label().dataset.w === '-' ? 20 : 120,
              duration: 500,
              ease: 'linear',
            }
          );
        },
      };
    };
  const variants: Record<string, Step[]> = {
    'retake refused, play, update': [
      [60, 'playAction'],
      [1000, 'updateAction', { data: { text: 'AT', mode: 'b' } }],
      [2000, 'playAction'],
      [3000, 'updateAction', { data: { text: 'B' } }],
    ],
    'retake refused, play': [
      [60, 'playAction'],
      [1000, 'updateAction', { data: { text: 'AT', mode: 'b' } }],
      [2000, 'playAction'],
    ],
    'update, retake refused, play, update, update': [
      [60, 'playAction'],
      [700, 'updateAction', { data: { text: 'A' } }],
      [1500, 'updateAction', { data: { text: 'AT', mode: 'b' } }],
      [2500, 'playAction'],
      [3500, 'updateAction', { data: { text: 'B' } }],
      [4500, 'updateAction', { data: { text: 'C' } }],
    ],
  };
  for (const refuse of ['take', 'render'] as const) {
    for (const [name, list] of Object.entries(variants)) {
      test(`${refuse} refuses: ${name}`, async () => {
        const end = list.at(-1)![0] + 1200;
        const before = list.at(-1)![0] - 400;
        const after = end - 200;
        const bad = await mismatches(
          hooksOf(refuse),
          list,
          end,
          [[after], [before, after]],
          after
        );
        log(`r8 P3 ${refuse} refuses, ${name}: ${bad.length} mismatches`);
        expect(bad).toEqual([]);
      }, 120_000);
    }
  }
});

// ------------------------------------------------------------------------
// Fable, round 7, P3b: a retake to data the plan already knows the render
// refuses (R set off air first): the planner places the takeout and a cut,
// which resets first (finding 1, plan.ts's known refusal). One whose prepare
// refuses: live does not reset before a prepare refusal, and neither does
// the cut; the next play renders the old data again at rest, live and in
// export.
// Fable, round 7, P3b.
describe('a retake of data refused before', () => {
  const hooks: O['hooks'] = (box) => {
    const label = () => box.querySelector('span')!;
    return {
      prepare(data: Data) {
        if (data.text.includes('P')) throw new UnsupportedError('no P');
        return data.text;
      },
      render(data: Data) {
        if (data.text.includes('R')) throw new UnsupportedError('no R');
        label().textContent = data.text;
        label().dataset.w = box.style.opacity || '-';
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0, x: 0 },
          {
            opacity: 1,
            x: label().dataset.w === '-' ? 20 : 120,
            duration: 500,
            ease: 'linear',
          }
        ),
    };
  };
  const list = (text: string): Step[] => [
    [20, 'updateAction', { data: { text } }],
    [60, 'playAction'],
    [1000, 'updateAction', { data: { text, mode: 'b' } }],
    [2000, 'playAction'],
    [3000, 'updateAction', { data: { text: 'B' } }],
  ];
  test('R off air first, then a retake to R', async () => {
    const bad = await mismatches(
      hooks,
      list('R'),
      4200,
      [[4000], [2600, 4000]],
      4000
    );
    expect(bad).toEqual([]);
  }, 120_000);
  // Live's next play after the cut prepares and renders again, and export's
  // plan has it render again there.
  test('a retake to P (prepare refuses)', async () => {
    const bad = await mismatches(hooks, list('P'), 4200, [
      [4000],
      [2600, 4000],
    ]);
    expect(bad).toEqual([]);
  }, 120_000);
});

// ------------------------------------------------------------------------
// Fable, round 7, P5: every cut, with a render that reads what the
// animations show. Live's #offAir cancels every animation, renders the old
// data, then resets. In place: in() refuses (after an out that animates,
// and after none), render refuses, prepare refuses; a retake: the take
// refuses, the render refuses, prepare refuses. The two a retake's reset
// decides (finding 1) equal live; the other five, at the next play, whose
// prepare and render live performs again, and export too.
// Fable, round 7, P5.
describe('the cut render reads what the animations show', () => {
  const hooks: O['hooks'] = (box) => {
    const label = () => box.querySelector('span')!;
    return {
      prepare(data: Data) {
        if (data.text.includes('P')) throw new UnsupportedError('no P');
        return data.text;
      },
      render(data: Data) {
        if (data.text.includes('R')) throw new UnsupportedError('no R');
        label().textContent = data.text;
        label().dataset.w = `${box.style.opacity || '-'}/${label().style.opacity || '-'}`;
      },
      take: (_step: number, data: Data) => {
        if (data.text.includes('T')) throw new UnsupportedError('no T');
        return fromTo(
          box,
          { opacity: 0, x: 0 },
          {
            opacity: 1,
            x: label().dataset.w === '-/-' ? 20 : 120,
            duration: 500,
            ease: 'linear',
          }
        );
      },
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              out: next.text.includes('N')
                ? undefined
                : () =>
                    fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0.2, duration: 200, ease: 'linear' }
                    ),
              in: () => {
                if (next.text.includes('X')) throw new UnsupportedError('no X');
                return fromTo(
                  label(),
                  { opacity: 0.2 },
                  { opacity: 1, duration: 300, ease: 'linear' }
                );
              },
            }
          : undefined,
    };
  };
  const refusals: [string, object][] = [
    ['in() refuses after an out', { text: 'AX' }],
    ['in() refuses, no out', { text: 'NX' }],
    ['in place, render refuses', { text: 'AR' }],
    ['in place, prepare refuses', { text: 'AP' }],
    ['retake, take refuses', { text: 'AT', mode: 'b' }],
    ['retake, render refuses', { text: 'AR', mode: 'b' }],
    ['retake, prepare refuses', { text: 'AP', mode: 'b' }],
  ];
  for (const [name, data] of refusals) {
    const list: Step[] = [
      [60, 'playAction'],
      [1000, 'updateAction', { data }],
      [2000, 'playAction'],
      [3000, 'updateAction', { data: { text: 'B' } }],
    ];
    const seeks = [[4000], [2600, 4000], [1600, 2600, 4000]];
    const body = async () => {
      const bad = await mismatches(hooks, list, 4200, seeks);
      log(`r8 P5 ${name}: ${bad.length} mismatches`);
      expect(bad).toEqual([]);
    };
    test(name, body, 120_000);
  }
});

for (const [rn, bad] of [
  ['take', T],
  ['render', R],
] as const) {
  const base: Step[] = [
    [60, 'playAction'],
    [1000, 'updateAction', { data: bad }],
    [2000, 'playAction'],
    [3000, 'updateAction', { data: { text: 'B' } }],
  ];
  const sets = [
    [4000],
    [2600, 4000],
    [1700, 2600, 4000],
    [4000, 1700],
    [1300, 4000, 1300],
  ];
  cases.push([`A0 ${rn}: base`, { hooks: reading() }, base, 4200, sets]);
  cases.push([
    `A1 ${rn}: a loop`,
    { hooks: reading(), loop: true },
    base,
    4200,
    sets,
  ]);
  cases.push([
    `A2 ${rn}: rest()`,
    { hooks: reading((box) => ({ rest: () => set(box, { opacity: 0.5 }) })) },
    base,
    4200,
    sets,
  ]);
  cases.push([
    `A2b ${rn}: rest() and a loop`,
    {
      loop: true,
      hooks: reading((box) => ({ rest: () => set(box, { opacity: 0.5 }) })),
    },
    base,
    4200,
    sets,
  ]);
  cases.push([
    `A3 ${rn}: reset() writes`,
    {
      hooks: reading((box) => ({ reset: () => void (box.dataset.z = 'rest') })),
    },
    base,
    4200,
    sets,
  ]);
  cases.push([
    `A8 ${rn}: a takeout that animates nothing`,
    { hooks: reading(() => ({ takeout: () => undefined })) },
    base,
    4200,
    sets,
  ]);
  // Actions that come during the retake's takeout (1000 to 1400).
  for (const [an, action] of [
    ['play', [1200, 'playAction']],
    ['stop', [1200, 'stopAction']],
    ['update', [1200, 'updateAction', { data: { text: 'C' } }]],
    [
      'update-skip',
      [1200, 'updateAction', { data: { text: 'C' }, skipAnimation: true }],
    ],
    ['flash', [1200, 'customAction', { id: 'flash' }]],
    ['play at the takeout end', [1400, 'playAction']],
    [
      'update at the takeout end',
      [1400, 'updateAction', { data: { text: 'C' } }],
    ],
  ] as [string, Step][]) {
    cases.push([
      `A4 ${rn}: ${an} during the takeout`,
      { hooks: reading() },
      [
        [60, 'playAction'],
        [1000, 'updateAction', { data: bad }],
        action,
        [2400, 'playAction'],
        [3400, 'updateAction', { data: { text: 'B' } }],
      ],
      4600,
      [[4400], [2000, 4400], [1300, 2000, 4400], [4400, 1300]],
    ]);
    cases.push([
      `A4L ${rn}: ${an} during the takeout, a loop`,
      { hooks: reading(), loop: true },
      [
        [60, 'playAction'],
        [1000, 'updateAction', { data: bad }],
        action,
        [2400, 'playAction'],
        [3400, 'updateAction', { data: { text: 'B' } }],
      ],
      4600,
      [[4400], [2000, 4400], [1300, 2000, 4400], [4400, 1300]],
    ]);
  }
  // The refused retake in a resumed stretch: a candidate before it.
  cases.push([
    `A5 ${rn}: after an update in place, resumed`,
    { hooks: reading() },
    [
      [60, 'playAction'],
      [700, 'updateAction', { data: { text: 'A' } }],
      [1500, 'updateAction', { data: { ...bad, text: bad.text + 'A' } }],
      [2500, 'playAction'],
      [3500, 'updateAction', { data: { text: 'B' } }],
      [4500, 'updateAction', { data: { text: 'C' } }],
    ],
    5700,
    [
      [400, 5500],
      [400, 1300, 2300, 5500],
      [1300, 5500, 1300],
      [5500, 400, 3900],
      [400, 1700, 400, 3900, 1700],
    ],
  ]);
  // Two refused retakes, the graphic taken again between.
  cases.push([
    `A6 ${rn}: two refused retakes`,
    { hooks: reading() },
    [
      [60, 'playAction'],
      [1000, 'updateAction', { data: bad }],
      [2000, 'playAction'],
      [3000, 'updateAction', { data: { text: 'B' } }],
      [4000, 'updateAction', { data: { ...bad, text: bad.text + 'B' } }],
      [5000, 'playAction'],
      [6000, 'updateAction', { data: { text: 'C' } }],
    ],
    7200,
    [
      [7000],
      [3600, 7000],
      [1700, 3600, 4700, 7000],
      [7000, 3600],
      [4700, 7000, 2700],
    ],
  ]);
}

// A7: a retake to data whose render refusal the plan knows (set off air first).
for (const loop of [false, true]) {
  cases.push([
    `A7 known render refusal${loop ? ', a loop' : ''}`,
    { hooks: reading(), loop },
    [
      [20, 'updateAction', { data: { text: 'R' } }],
      [60, 'playAction'],
      [700, 'updateAction', { data: { text: 'A' } }],
      [1500, 'updateAction', { data: { text: 'R', mode: 'b' } }],
      [2500, 'playAction'],
      [3500, 'updateAction', { data: { text: 'B' } }],
    ],
    4700,
    [[4500], [400, 4500], [1300, 2300, 4500], [4500, 1300], [400, 1700, 400]],
  ]);
}

// Fable, round 8, A.
describe('the cut after a refused retake', () => {
  for (const [name, options, list, end, sets] of cases) {
    if (only && !name.includes(only)) continue;
    test(
      name,
      async () => {
        const bad = await probe(name, options, list, end, sets);
        expect(bad).toEqual([]);
      },
      240_000
    );
  }
});

// Fable, round 8, E.
describe('a refused retake after a long period on air', () => {
  for (const kind of ['none', 'in() refuses', 'retake refuses'] as const) {
    test(
      kind,
      async () => {
        const N = 400;
        const s: ScheduledAction[] = [at(55, 'playAction')];
        let t = 1005;
        for (let i = 0; i < N; i++) {
          s.push(at(t, 'updateAction', { data: { text: `u${i}` } }));
          t += 500;
        }
        if (kind === 'in() refuses')
          s.push(at(t, 'updateAction', { data: { text: 'X' } }));
        if (kind === 'retake refuses')
          s.push(at(t, 'updateAction', { data: { text: 'T', mode: 'b' } }));
        const end = t + 2000;
        resetCounts();
        const entered: string[] = [];
        const g = await exportOf(
          { hooks: eHooks },
          s,
          undefined,
          [],
          entered as any
        );
        const t0 = performance.now();
        const a = await g(end);
        const ms = performance.now() - t0;
        const c1 = { ...counts() };
        const b = await g(t - 2500);
        const c2 = { ...counts() };
        const ref = await exportOf({ hooks: eHooks }, s, 'load');
        const ra = await ref(end);
        const rb = await (
          await exportOf({ hooks: eHooks }, s, 'load')
        )(t - 2500);
        say(
          `E ${kind} N=${N}: first seek after the end ${ms.toFixed(0)} ms, build steps ${c1.step ?? 0}, rewinds ${c1.rewind ?? 0}, walk emptied ${c1.walkEmptied ?? 0}, entered ${JSON.stringify((entered as any[]).map((e: any) => e.how))}; then 5 updates back: steps ${(c2.step ?? 0) - (c1.step ?? 0)}, rewinds ${(c2.rewind ?? 0) - (c1.rewind ?? 0)}; frames ${a === ra && b === rb ? 'equal' : 'DIFFER'}`
        );
        expect(a).toBe(ra);
        expect(b).toBe(rb);
      },
      300_000
    );
  }
});

// Opus, round 8, A.
describe('marks across a refused retake', () => {
  for (const [refuse, end] of [
    ['take', 'refused'],
    ['render', 'refused'],
    ['none', 'stop'],
    ['none', 'retake'],
    ['none', 'none'],
  ] as const) {
    test(`${refuse} / ${end}`, async () => {
      const options: O = { hooks: hooksOf(refuse) };
      const schedule = scheduleA(end);
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf(options, schedule, undefined, drops, entered);
      const seeks = '23500,10550,15550'.split(',').map(Number);
      const per: string[] = [];
      for (const t of seeks) {
        const before = { ...counts() };
        const n = entered.length;
        const got = await g(t);
        const ref = await (await exportOf(options, schedule, 'load'))(t);
        expect(got, `${t}`).toBe(ref);
        const after = counts();
        per.push(
          `${t}: ${entered
            .slice(n)
            .map((e) => `${e.how}@${e.at}`)
            .join(
              ','
            )} steps ${(after.step ?? 0) - (before.step ?? 0)} emptied ${(after.walkEmptied ?? 0) - (before.walkEmptied ?? 0)}`
        );
      }
      log(`A ${refuse}/${end}: ${per.join(' | ')}`);
      expect(drops).toEqual([]);
    }, 120_000);
  }
});

// Opus r8 B: after the walk empties at a refused retake, the next period's
// marks: rewinds into them, against the load, every seek order.
// Opus, round 8, B.
describe('the period after a refused retake', () => {
  const schedB = (extra: boolean): ScheduledAction[] => {
    const s: ScheduledAction[] = [at(60, 'playAction')];
    for (let i = 1; i <= 5; i++)
      s.push(at(i * 1000, 'updateAction', { data: { text: `A${i}` } }));
    s.push(at(6000, 'updateAction', { data: { text: 'XT', mode: 'b' } }));
    if (extra) s.push(at(6600, 'updateAction', { data: { text: 'Y' } }));
    s.push(at(7000, 'playAction'));
    for (let i = 8; i <= 13; i++)
      s.push(at(i * 1000, 'updateAction', { data: { text: `B${i}` } }));
    return s;
  };
  for (const refuse of ['take', 'render'] as const)
    for (const extra of [false, true])
      for (const seeks of [
        [12550, 9550, 11250, 8350],
        [6450, 12550, 9550],
        [9550, 3550, 12550, 6800, 10200],
        [13900, 2000, 9000],
      ])
        test(`${refuse} ${extra ? '+off-air change' : ''} seeks ${seeks}`, async () => {
          const options: O = { hooks: hooksOf(refuse) };
          for (const mode of ['watch', 'check'] as const) {
            const r = await compare(options, schedB(extra), seeks, mode);
            log(
              `B ${refuse} ${extra} ${mode} ${seeks}: ${r.entered.map((e) => `${e.how}@${e.at}`).join(',')} ${JSON.stringify(r.counts)}`
            );
          }
        }, 120_000);
});

// Opus r8 A2: a play whose take refuses (data set off air first), after a
// stop: the walk empties before the take (not a candidate finalize finds)
// and forgets the marks it kept across the stop's reset.
// Opus, round 8, A2.
describe('marks across a refused play', () => {
  const sched = (refusedPlay: boolean): ScheduledAction[] => {
    const s: ScheduledAction[] = [at(60, 'playAction')];
    for (let i = 1; i <= 20; i++)
      s.push(at(i * 1000, 'updateAction', { data: { text: `A${i}` } }));
    s.push(at(21000, 'stopAction'));
    s.push(at(22000, 'updateAction', { data: { text: 'XT' } }));
    if (refusedPlay) s.push(at(23000, 'playAction'));
    return s;
  };
  for (const refusedPlay of [true, false])
    test(`refused play ${refusedPlay}`, async () => {
      const options: O = { hooks: hooksOf('take') };
      const schedule = sched(refusedPlay);
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf(options, schedule, undefined, drops, entered);
      const per: string[] = [];
      for (const t of [24500, 21300]) {
        const before = { ...counts() };
        const n = entered.length;
        const got = await g(t);
        const ref = await (await exportOf(options, schedule, 'load'))(t);
        expect(got, `${t}`).toBe(ref);
        const after = counts();
        per.push(
          `${t}: ${entered
            .slice(n)
            .map((e) => `${e.how}@${e.at}`)
            .join(
              ','
            )} steps ${(after.step ?? 0) - (before.step ?? 0)} emptied ${(after.walkEmptied ?? 0) - (before.walkEmptied ?? 0)}`
        );
      }
      log(`A2 refusedPlay=${refusedPlay}: ${per.join(' | ')}`);
      expect(drops).toEqual([]);
    }, 120_000);
});

for (const refusal of ['take', 'render', 'known-render'] as const)
  for (const key of ['none', 'rest', 'reset'] as const)
    for (const loop of [false, true]) {
      // Sol, round 8.
      test(`a refused retake (${refusal}), key ${key}, loop ${loop}: every frame on two seek paths as live, no drop, the plans as the whole plan`, async () => {
        const hooks: O['hooks'] = (box) => {
          const label = () => box.querySelector('span')!;
          return {
            prepare: (data: D) => data.text,
            render(data: D) {
              if (refusal !== 'take' && data.text === 'R')
                throw new UnsupportedError('R');
              label().textContent = data.text;
              label().dataset.seen = box.style.opacity || '-';
            },
            take: (_s: number, data: D) => {
              if (refusal === 'take' && data.text === 'R')
                throw new UnsupportedError('R');
              return fromTo(
                box,
                { opacity: 0, x: 0 },
                {
                  opacity: 1,
                  x: label().dataset.seen === '-' ? 20 : 120,
                  duration: 500,
                  ease: 'linear',
                }
              );
            },
            ...(loop
              ? {
                  whileOnAir: () =>
                    fromTo(
                      label(),
                      { x: 0 },
                      {
                        x: 50,
                        duration: 400,
                        iterations: Infinity,
                        ease: 'linear',
                      }
                    ),
                }
              : {}),
            ...(key === 'rest'
              ? { rest: () => set(box, { opacity: 0.2, x: 0 }) }
              : {}),
            ...(key === 'reset'
              ? {
                  reset: () => {
                    box.style.opacity = '';
                    box.style.transform = '';
                    label().style.transform = '';
                  },
                }
              : {}),
          };
        };
        const events: Event[] = [
          ...(refusal === 'known-render'
            ? [
                [
                  20,
                  'updateAction',
                  { data: { text: 'R', mode: 'b' } },
                ] as Event,
                [
                  40,
                  'updateAction',
                  { data: { text: 'H', mode: 'a' } },
                ] as Event,
              ]
            : []),
          [60, 'playAction'],
          [700, 'updateAction', { data: { text: 'A' } }],
          [1400, 'updateAction', { data: { text: 'R', mode: 'b' } }],
          [2100, 'playAction'],
          [2900, 'updateAction', { data: { text: 'B' } }],
          [3600, 'updateAction', { data: { text: 'C' } }],
        ];
        const live = makeGraphic({ hooks });
        hosts.push(live.host);
        await live.loaded;
        const frames = new Map<number, string>();
        const calls: Promise<any>[] = [];
        for (const [t, type, params] of events) {
          await live.clock.advance(t, (t) => frames.set(t, live.styles()), {
            holdFrame: true,
          });
          calls.push(
            Promise.resolve((live.graphic as any)[type](params ?? {})).catch(
              (e) => e
            )
          );
          await flush();
        }
        await live.clock.advance(4400, (t) => frames.set(t, live.styles()));
        // A seek past an action live refused answers it (item 82).
        const answers = seekAnswers(
          await Promise.all(calls),
          events.map(atEvent)
        );
        const times = [640, 1200, 1760, 1840, 2060, 2660, 3280, 3880, 4320];
        let refPlan: any;
        for (const mode of ['load', 'whole', 'on', 'check']) {
          for (const path of [
            times,
            [4320, 1200, 3280, 1840, 3880, 640, 2660, 2060, 4320],
          ]) {
            const drops: any[] = [];
            let plan: any;
            const g = makeGraphic({
              hooks:
                mode === 'load'
                  ? (box, gg) => ({ ...hooks!(box, gg), checkpoints: false })
                  : hooks,
              renderType: 'non-realtime',
              characteristics: {
                ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
                ...(mode === 'check' ? { v_tempoCheckpoints: 'check' } : {}),
                v_tempoProbe: (m: any) => {
                  if (m.dropped) drops.push(m.dropped);
                  if (m.planned) plan = m.planned;
                },
              },
            });
            hosts.push(g.host);
            await g.loaded;
            await g.graphic.setActionsSchedule({
              schedule: events.map(atEvent),
            });
            for (const t of path) {
              const answer = await g.graphic.goToTime({ timestamp: t });
              expect(answer, `${mode} at ${t}`).toEqual(answers(t, answer));
              expect(g.styles(), `${mode} at ${t}`).toBe(frames.get(t));
            }
            expect(drops, mode).toEqual([]);
            const p = plan();
            const steps = p.steps.map(
              (s: any) => `${s.kind}@${s.at}:${s.event}`
            );
            if (mode === 'whole') refPlan = steps;
            else if (refPlan) expect(steps, `${mode} plan`).toEqual(refPlan);
            g.host.remove();
          }
        }
      }, 30000);
    }
