import { gsap } from 'gsap';
import { describe, expect, test } from 'vitest';
import { timelineHandle, timelineParts } from '../src/gsap.ts';

type Timeline = gsap.core.Timeline;

/**
 * GSAP handovers of a kept timeline, in non-real time against real time.
 *
 * A kept timeline is made once, in setup(): paused, maybe with a delay,
 * maybe positioned. A hook returns it in one of the ways below. Real time
 * plays what the hook returns through timelineHandle(); non-real time
 * builds it with timelineParts and places it, either the first time the
 * replay sees it, or after a pass that built it, ran it to its end and
 * reverted it (a planning pass, or a frame sought earlier).
 */

/** `v` goes 0 to 1 over 1 s; the rest state is -1, so a frame drawn shows. */
const REST = -1;
const DURATION = 1;

const handovers = {
  'as is': (t: Timeline) => t,
  'play()': (t: Timeline) => t.play(),
  'play(0)': (t: Timeline) => t.play(0),
  'restart()': (t: Timeline) => t.restart(),
  'restart(true)': (t: Timeline) => t.restart(true),
  'reverse()': (t: Timeline) => t.reverse(),
  'pause(0)': (t: Timeline) => t.pause(0),
  'pause()': (t: Timeline) => t.pause(),
  'resume()': (t: Timeline) => t.resume(),
  // kill() returns nothing: the hook returns the timeline.
  killed: (t: Timeline) => (t.kill(), t),
} satisfies Record<string, (t: Timeline) => Timeline>;
type Handover = keyof typeof handovers;

/** Where setup() leaves it. */
const positions = { 'at 0': 0, 'part way': 0.5, 'at its end': DURATION };
type Position = keyof typeof positions;

const delays = { 'no delay': 0, 'a delay': 0.3 };
type Delay = keyof typeof delays;

/**
 * Which pass of the replay builds it: the first to see it; after a pass
 * that built it returned the same way; after a pass that built it returned
 * as it is (an earlier schedule, or another hook, returned it first).
 */
const passes = [
  'first pass',
  'after a revert',
  'after an as-is revert',
] as const;
type Pass = (typeof passes)[number];

interface Case {
  handover: Handover;
  position: Position;
  delay: Delay;
  pass: Pass;
}

/** The times read, in s after the hook returned it; off the edges. */
const times = [0.05, 0.2, 0.35, 0.6, 0.85, 1.1, 1.25, 1.4, 2];

const kept = (model: { v: number }, { position, delay }: Case) => {
  const timeline = gsap
    .timeline({ paused: true, delay: delays[delay] })
    .fromTo(model, { v: 0 }, { v: 1, duration: DURATION, ease: 'none' });
  // Not sought at 0: a seek to 0 drops the delay.
  if (positions[position]) timeline.totalTime(positions[position]);
  return timeline;
};

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Real time: setup() makes it, time passes, load() applies the rest state,
 * the hook returns it, timelineHandle() plays it; then GSAP's root is
 * rendered at each time after, as frames would. All in one synchronous
 * run, so no frame of GSAP's own ticker comes between (and
 * timelineHandle()'s stall listener, added from a microtask, finds it
 * killed at the end).
 */
function realTime(c: Case) {
  const root = gsap.globalTimeline;
  const model = { v: 0 };
  const timeline = kept(model, c);
  root.totalTime(root.time() + 1);
  model.v = REST;
  const returned = handovers[c.handover](timeline);
  const start = root.time();
  timelineHandle(returned);
  const length = returned.parent ? Math.max(0, returned.endTime() - start) : 0;
  const values = times.map((time) => {
    root.totalTime(start + time);
    return round(model.v);
  });
  timeline.kill();
  return { values, length: round(length) };
}

/**
 * Non-real time, as replay() does it: the rest state, the hook, build(),
 * then place() while the segment lasts and toEnd() after; see `passes`.
 */
function nonRealTime(c: Case) {
  const around = timelineParts.around!;
  const model = { v: 0 };
  const timeline = kept(model, c);
  if (c.pass !== 'first pass') {
    around(() => {
      model.v = REST;
      const earlier =
        handovers[c.pass === 'after a revert' ? c.handover : 'as is'];
      const part = timelineParts.build(earlier(timeline));
      timelineParts.toEnd(part);
      timelineParts.revert(part);
    });
  }
  const result = around(() => {
    model.v = REST;
    const part = timelineParts.build(handovers[c.handover](timeline));
    const length = timelineParts.length(part) / 1000;
    const values = times.map((time) => {
      if (time >= length) timelineParts.toEnd(part);
      else timelineParts.place(part, time * 1000);
      return round(model.v);
    });
    timelineParts.revert(part);
    return { values, length: round(length) };
  });
  timeline.kill();
  return result;
}

/**
 * The cases that differ from real time, and why. Every one is after a
 * revert: the revert leaves a kept timeline at 0, parked, and it is put
 * back where it was first returned when the graphic moves it or a hook
 * returns it as it is.
 */
const differs = ({ handover, position, delay, pass }: Case) => {
  if (pass === 'first pass' || position === 'at 0') return undefined;
  switch (handover) {
    case 'play()':
    case 'resume()':
      // Known; docs/pages/gsap.html, "Delays and positions", says to return
      // it as it is at its end. At its end, real time ends it at once and
      // draws nothing; non-real time puts it back at its end, which draws
      // its end. Only after a pass that returned it as it is: one that
      // returned it so at its end never built it (it had left its parent,
      // as a killed one has).
      return position === 'at its end' && pass === 'after an as-is revert'
        ? `documented: ${handover} on a kept timeline at its end`
        : undefined;
    case 'restart(true)':
      // Known; docs/pages/gsap.html, "Delays and positions", says to draw
      // its start in rest(). Real time draws its start (v = 0) during the
      // delay, as restart(true) seeks back from where setup() left it and
      // renders the tween back to its start. A pass that returned it with
      // restart(true) first saw it at 0, after the hook, so non-real time
      // does not know it stood elsewhere: after a revert it finds it at its
      // start already, nothing renders and the rest state stays.
      return delay === 'a delay' && pass === 'after a revert'
        ? 'documented: restart(true) of a positioned kept timeline with a delay, first returned so'
        : undefined;
    default:
      return undefined;
  }
};

const cases: Case[] = (Object.keys(handovers) as Handover[]).flatMap(
  (handover) =>
    (Object.keys(positions) as Position[]).flatMap((position) =>
      (Object.keys(delays) as Delay[]).flatMap((delay) =>
        passes.map((pass) => ({ handover, position, delay, pass }))
      )
    )
);

describe('a kept timeline handed over draws in non-real time as in real time', () => {
  for (const c of cases) {
    const name = `${c.handover}, ${c.position}, ${c.delay}, ${c.pass}`;
    const why = differs(c);
    // A case that differs is expected to fail; one that starts to pass
    // fails this test, so the table is updated with it.
    (why ? test.fails : test)(why ? `${name} (${why})` : name, () => {
      expect(nonRealTime(c)).toEqual(realTime(c));
    });
  }
});

describe('a kept timeline at its end, parked by a revert, returned again in the same pass', () => {
  /**
   * After a revert, a hook returns it as it is, it ends, and a later hook
   * returns it as `then` does: the values of that later part at `times`.
   */
  const later = (then: (t: Timeline) => Timeline) => {
    const around = timelineParts.around!;
    const model = { v: 0 };
    const timeline = kept(model, {
      handover: 'as is',
      position: 'at its end',
      delay: 'no delay',
      pass: 'after a revert',
    });
    around(() => {
      const part = timelineParts.build(timeline);
      timelineParts.toEnd(part);
      timelineParts.revert(part);
    });
    const values = around(() => {
      model.v = REST;
      const first = timelineParts.build(timeline);
      timelineParts.toEnd(first);
      const part = timelineParts.build(then(timeline));
      const length = timelineParts.length(part) / 1000;
      const values = times.map((time) => {
        if (time >= length) timelineParts.toEnd(part);
        else timelineParts.place(part, time * 1000);
        return round(model.v);
      });
      timelineParts.revert(part);
      return values;
    });
    timeline.kill();
    return values;
  };

  test('as it is again, it draws nothing, as real time', () => {
    expect(later((t) => t)).toEqual(times.map(() => REST));
  });

  test('with reverse(), it runs back from its end, as real time', () => {
    expect(later((t) => t.reverse())).toEqual(
      times.map((time) => round(Math.max(0, DURATION - time)))
    );
  });
});
