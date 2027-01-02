import { writeFileSync } from 'node:fs';
import { gsap } from 'gsap';
import { expect, test, vi } from 'vitest';
import type { GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

// Moot round 2 probe (Fable): the cut made once the action has answered,
// against the cut in the callback, no cut, and the action between two frames.

const { tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  return {
    tick: (ms = 20) => {
      now += ms;
      gsap.ticker.tick();
    },
  };
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const onRoot = () => gsap.globalTimeline.getChildren(false).length;

type Action = 'stop' | 'update' | 'play';
type From = 'child' | 'call' | 'onUpdate' | 'onRepeat';
/** Where the cut is made. */
type Mode = 'none' | 'callback' | 'then' | 'between';
interface Shape {
  name: string;
  vars: gsap.TimelineVars;
  cut: (take: gsap.core.Timeline) => unknown;
}
interface Case {
  from: From;
  action: Action;
  skipAnimation: boolean;
  stall: number;
  frame: number;
  shape: Shape;
  nested: boolean;
  later: boolean;
}

const played = async (
  { from, action, skipAnimation, stall, frame, shape, nested, later }: Case,
  mode: Mode
) => {
  gsap.globalTimeline.clear().resume();
  gsap.ticker.wake();
  tick();
  const page: string[] = [];
  vi.stubGlobal('reportError', (error: Error) => page.push(error.message));
  const x = { v: 0 };
  const y = { v: 0 };
  let [ends, takes, frames] = [0, 0, 0];
  let [asked, due] = [false, false];
  let [cutAt, answeredAt, code] = [-1, -1, 0];
  let repeating!: gsap.core.Timeline;
  // The take whose callback asked: an update builds another.
  let mine!: gsap.core.Timeline;
  let askedAt = -1;
  const cut = () => {
    cutAt = frames;
    shape.cut(mine);
  };
  const call = () => {
    const options = { skipAnimation };
    const answer = (
      action === 'stop'
        ? graphic.stopAction(options)
        : action === 'play'
          ? graphic.playAction({ goto: 0, ...options })
          : graphic.updateAction({ data: { text: 'B' }, ...options })
    ) as Promise<{ statusCode: number } | undefined>;
    void answer.then((got) => {
      answeredAt = frames;
      code = got?.statusCode ?? 200;
    });
    return answer;
  };
  const ask = () => {
    if (asked) return;
    asked = true;
    mine = repeating;
    askedAt = frames;
    if (mode === 'between') {
      due = true;
      return;
    }
    const answer = call();
    if (mode === 'callback') cut();
    // As the page would have it.
    if (mode === 'then') void answer.then(() => cut());
  };
  const by = (which: From) => () => void (which === from && ask());
  const hooks = {
    render() {},
    take() {
      if (++takes > 1 && action === 'play') return;
      const done = { onComplete: () => void ends++ };
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          ...shape.vars,
          ...(nested ? {} : done),
          onRepeat: by('onRepeat'),
          onUpdate: () => void (timeline.totalTime() > 0.2 && by('onUpdate')()),
        })
        .fromTo(
          x,
          { v: 0 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete: by('child'),
          }
        );
      timeline.call(by('call'), [], 0.15);
      repeating = timeline;
      return nested ? gsap.timeline(done).add(timeline) : timeline;
    },
    takeout: () => gsap.timeline().to(x, { v: 0.5, duration: 0.1 }),
    rest: () => [[x, { v: 0 }]],
  } as unknown as GsapHooks<any, any>;
  const graphic = element(() => hooks, { supportsNonRealTime: false });
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  await settle();
  void graphic.playAction({});
  await settle();

  const shown: number[] = [];
  const step = async (ms: number) => {
    frames++;
    tick(ms);
    if (due) {
      // Between two frames: right after the frame whose callback asked.
      due = false;
      void call();
      cut();
    }
    await settle();
    if (asked) shown.push(+x.v.toFixed(3));
  };
  for (let i = 0; i < 6; i++) await step(frame);
  await step(stall);
  for (let i = 0; i < 80; i++) await step(frame);
  const cutBeforeLater = mode === 'none' || cutAt >= 0;
  if (later && asked) mine.to(y, { v: 5, duration: 0.1, ease: 'none' });
  for (let i = 0; i < 30; i++) await step(frame);
  const result = {
    asked,
    shown: shown.join(' '),
    ends,
    added: +y.v.toFixed(3),
    root: onRoot(),
    code,
    answered: answeredAt < 0 ? -1 : answeredAt - askedAt,
    cut: cutAt < 0 ? -1 : cutAt - askedAt,
    cutBeforeLater,
    page: page.join('|'),
  };
  (graphic as unknown as HTMLElement).remove();
  return result;
};

const shapes: Shape[] = [
  {
    name: 'r1 yoyo, yoyo(false)',
    vars: { repeat: 1, yoyo: true },
    cut: (take) => take.yoyo(false),
  },
  {
    name: 'r2 yoyo, repeat(1)',
    vars: { repeat: 2, yoyo: true },
    cut: (take) => take.repeat(1),
  },
  { name: 'r2, repeat(1)', vars: { repeat: 2 }, cut: (take) => take.repeat(1) },
  {
    name: 'r1 yoyo, repeat(0)',
    vars: { repeat: 1, yoyo: true },
    cut: (take) => take.repeat(0),
  },
  { name: 'r2, repeat(0)', vars: { repeat: 2 }, cut: (take) => take.repeat(0) },
  {
    name: 'r1, yoyo(true)',
    vars: { repeat: 1 },
    cut: (take) => take.yoyo(true),
  },
];
const patterns = [
  { name: 'stall 350', stall: 350, frame: 20 },
  { name: 'even 20', stall: 20, frame: 20 },
  { name: 'even 120', stall: 120, frame: 120 },
  { name: 'stall 700', stall: 700, frame: 20 },
];

test('the cut once the action has answered', async () => {
  const rows: Record<string, unknown>[] = [];
  const count = { cases: 0, fault: 0, thenNotNone: 0, thenNotBetween: 0 };
  const same = (a: object, b: object, keys: string[]) =>
    keys.every(
      (key) =>
        (a as Record<string, unknown>)[key] ===
        (b as Record<string, unknown>)[key]
    );
  for (const action of ['stop', 'update', 'play'] as Action[])
    for (const skipAnimation of [true, false])
      for (const from of ['child', 'call', 'onUpdate', 'onRepeat'] as From[])
        for (const pattern of patterns)
          for (const shape of shapes)
            for (const nested of [false, true])
              for (const later of [false, true]) {
                const how: Case = {
                  from,
                  action,
                  skipAnimation,
                  stall: pattern.stall,
                  frame: pattern.frame,
                  shape,
                  nested,
                  later,
                };
                const got = {
                  none: await played(how, 'none'),
                  callback: await played(how, 'callback'),
                  then: await played(how, 'then'),
                  between: await played(how, 'between'),
                };
                count.cases++;
                const picture = ['shown', 'ends', 'added', 'root', 'page'];
                // The fault: the cut in the callback, against the same calls
                // between two frames.
                const fault = !same(got.callback, got.between, picture);
                // The way round, against no cut (its answer too), and against
                // the calls between two frames.
                const thenNotNone = !same(got.then, got.none, [
                  ...picture,
                  'code',
                  'answered',
                ]);
                const thenNotBetween = !same(got.then, got.between, picture);
                if (fault) count.fault++;
                if (thenNotNone) count.thenNotNone++;
                if (thenNotBetween) count.thenNotBetween++;
                rows.push({
                  action,
                  skipAnimation,
                  from,
                  pattern: pattern.name,
                  shape: shape.name,
                  nested,
                  later,
                  fault,
                  thenNotNone,
                  thenNotBetween,
                  ...got,
                });
              }
  writeFileSync(process.env.OUT!, JSON.stringify(rows));
  console.log(JSON.stringify(count));
  expect(count.cases).toBeGreaterThan(0);
}, 600_000);
