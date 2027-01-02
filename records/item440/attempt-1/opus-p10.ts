import { test, vi, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
import { writeFileSync } from 'node:fs';
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const { timelineHandle } = await import(`../src/v-${process.env.V}.ts`);
const settle = () =>
  new Promise<void>((r) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      r();
    };
    port2.postMessage(0);
  });
const add = (t: any, x: any, at?: any) =>
  t.to(x, { v: 5, duration: 0.1, ease: 'none' }, at);
const kid = (t: any) => t.getChildren(false)[0];

const kid2 = (t: any) => t.getChildren(false)[1];
let seed = +(process.env.SEED ?? 1);
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  seed ^= seed >>> 15;
  seed = Math.imul(seed, 2246822519) >>> 0;
  seed ^= seed >>> 13;
  return (seed >>> 0) / 4294967296;
};
const pick = (a: any[]) => a[Math.floor(rnd() * a.length)];
const nth = (t: any, n: number) => {
  const c = t.getChildren(false);
  return c[n % Math.max(1, c.length)];
};
const ops: Record<string, (t: any, x: any, fin: any, h: any) => void> = {
  r0: (t) => t.repeat(0),
  r0b: (t) => t.repeat(0),
  r1: (t) => t.repeat(1),
  r2: (t) => t.repeat(2),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  'y!': (t) => t.yoyo(!t.yoyo()),
  y0b: (t) => t.yoyo(false),
  y1b: (t) => t.yoyo(true),
  to: (t, x) => add(t, x),
  to0: (t, x) => add(t, x, 0),
  set: (t, x) => t.set(x, { v: 7 }),
  call: (t) => t.call(() => {}),
  from: (t, x) => t.from(x, { v: 6, duration: 0.1 }),
  add: (t, x) => t.add(gsap.timeline().to(x, { v: 4, duration: 0.2 }), 0.05),
  label: (t) => t.addLabel('a', 0.9),
  rd0: (t) => t.repeatDelay(0),
  rd2: (t) => t.repeatDelay(0.2),
  fin: (t, x, fin) => fin(),
  kdur: (t) => nth(t, 1)?.duration(0.1),
  kdurl: (t) => nth(t, 0)?.duration(0.45),
  kts: (t) => nth(t, 0)?.timeScale(2),
  krev: (t) => nth(t, 1)?.reverse(),
  kkill: (t) => nth(t, 1)?.kill(),
  krem: (t) => nth(t, 0) && t.remove(nth(t, 0)),
  kpause: (t) => nth(t, 0)?.pause(),
  kst: (t) => nth(t, 1)?.startTime(0.15),
  kinv: (t) => nth(t, 0)?.invalidate(),
  kall: (t) =>
    t
      .getChildren(false)
      .forEach((c: any) => c.duration() > 0.1 && c.duration(0.1)),
  krem2: (t) => {
    t.remove(nth(t, 0));
    nth(t, 0)?.duration(0.1);
  },
  krep: (t) => nth(t, 0)?.repeat?.(1),
  kprog: (t) => nth(t, 0)?.progress(0.5),
  pause: (t) => t.pause(),
  play: (t) => t.play(),
  resume: (t) => t.resume(),
  ts2: (t) => t.timeScale(2),
  ts5: (t) => t.timeScale(0.5),
  dur: (t) => t.duration(0.2),
  delay: (t) => t.delay(0.1),
  st: (t) => t.startTime(t.startTime() + 0.05),
  inval: (t) => t.invalidate(),
  tend: (t) => t.totalTime(t.totalDuration()),
  prog: (t) => t.progress(1),
  tt: (t) => t.totalTime(t.totalTime()),
  read: (t) => t.totalDuration(),
  gts: () => gsap.ticker.fps(60),
  writeA: (t, x, f, h) => {
    h.x0.v = 8;
  },
  kt: (t, x, f, h) => gsap.killTweensOf(h.x0),
};
const AF: Record<string, (t: any, x: any, s: any) => void> = {
  none: () => {},
  pp: (t) => t.pause().play(),
  rev: (t) => t.reverse(),
  to: (t, x) => t.to(x[2], { v: 9, duration: 0.1 }),
  fin: (t, x, s) => s.finish(),
  ppto: (t, x) => t.pause().play().to(x[2], { v: 9, duration: 0.1 }),
};
const played = async (h: any, change: any, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }];
  let onEnd: any = null;
  let ends = 0,
    called = false,
    longer = false;
  const set = [false, false, false];
  const act = () => {
    const b = timeline.totalDuration();
    h.x0 = x[0];
    const go = () => change(timeline, x[2], () => state.finish(), h);
    if (h.when === 'complete') {
      onEnd = go;
      state.finish();
    } else if (h.when === 'twice') {
      state.finish();
      go();
      state.finish();
    } else {
      state.finish();
      go();
    }
    longer = timeline.totalDuration() > b + 1e-6;
    void timelineHandle(timeline).finished.then(() => (set[1] = true));
    void timeline.then(() => void (set[2] = true));
  };
  const by = (f: string) => () => {
    if (f !== h.from || called) return;
    called = true;
    if (inside) act();
  };
  const timeline: any = gsap.timeline({
    repeat: h.repeat,
    yoyo: h.yoyo,
    repeatRefresh: h.refresh,
    repeatDelay: h.repeatDelay,
    onRepeat: by('onRepeat'),
    onComplete: () => {
      ends++;
      const f = onEnd;
      onEnd = null;
      f?.();
    },
  });
  const from = { v: 2 },
    to = { v: 1, ease: 'none', immediateRender: false };
  const vals = { n: 0 };
  const child = { ...to, onComplete: by('child') };
  timeline.fromTo(x[0]!, from, {
    ...to,
    ...(h.refresh ? { v: () => 1 + 0.001 * ++vals.n } : {}),
    duration: 0.3,
  });
  timeline.add(
    h.nested
      ? gsap
          .timeline({ repeat: 1, yoyo: true })
          .fromTo(x[1]!, from, { ...child, duration: 0.15 })
      : gsap.fromTo(x[1]!, from, { ...child, duration: 0.2 }),
    0
  );
  timeline.call(by('call'), [], 0.14);
  if (process.env.ENDCALL) timeline.call(() => {});
  if (h.extra === 'call0') timeline.call(() => {}, [], 0);
  if (h.extra === 'endcall') timeline.call(() => {});
  if (h.extra === 'stagger')
    timeline.to(
      [{ v: 0 }, { v: 0 }],
      { v: 1, duration: 0.1, stagger: 0.05 },
      0
    );
  if (h.extra === 'gap') timeline.to({}, { duration: 0.1 }, 0.4);
  if (h.extra === 'set0') timeline.set(x[2]!, { v: 3 }, 0);
  if (h.host !== null) {
    const g = gsap
      .timeline({ smoothChildTiming: h.host !== false })
      .add(timeline);
    if (h.host !== 'end') g.to({}, { duration: 9 });
    if (h.host === 'deep')
      gsap.timeline({ smoothChildTiming: true }).add(g).to({}, { duration: 9 });
  }
  const state = timelineHandle(timeline);
  void state.finished.then(() => (set[0] = true));
  const pic = () => x.map(({ v }) => +v.toFixed(3)).join(' ');
  for (let i = 0; i < 250 && !called; i++)
    tick(i % 3 === 1 ? h.stall : h.frame);
  if (!inside) act();
  const late = !called;
  const frame = pic();
  for (let i = 0; i < h.gap; i++) {
    tick(h.frame);
    if (i % 10 === 0) await settle();
  }
  await settle();
  const got: any = {
    late,
    frame,
    later: pic(),
    ends,
    root: gsap.globalTimeline.getChildren(false).length,
    set: set.map(Number).join(''),
    longer,
    vals: vals.n,
  };
  // what a later call does with it
  AF[h.after]!(timeline, x, state);
  {
    const a = [];
    for (let i = 0; i < 30; i++) {
      tick(h.frame);
      if (i % 7 === 0) a.push(pic());
    }
    a.push(pic());
    got.after = a.join('|');
    got.afterEnds = ends;
    got.errs = errors.length;
    got.t = [
      timeline.time(),
      timeline.iteration(),
      timeline.paused(),
      timeline.isActive(),
    ].join();
    got.afterRoot = gsap.globalTimeline.getChildren(false).length;
    errors.length = 0;
  }
  return got;
};
test('probe', async () => {
  gsap.ticker.wake();
  tick();
  const rows: any[] = [],
    N = +(process.env.N ?? 40000),
    names = Object.keys(ops),
    K = Object.keys(AF);
  const cutters = ['r0', 'r1', 'y0', 'y1', 'y!'];
  let k = 0;
  for (const c of [
    'pause,r1',
    'r1,pause',
    'pause,y0',
    'y0,pause',
    'pause,r0',
    'r0,pause',
    'kall',
    'kall,r0',
    'kall,r1',
    'kall,y0',
    'kall,fin,r0',
    'krem2,r0',
    'krem2,y0',
    'to0,y1',
    'y1,to0',
    'r0',
    'y0',
  ])
    for (const host of [null, true])
      for (const repeat of [1, 2, 3])
        for (const yoyo of [true, false])
          for (const gap of [30])
            for (const after of ['pp', 'fin', 'to', 'ppto'])
              for (const extra of ['', 'call0', 'set0', 'stagger'])
                for (const from of ['child', 'call']) {
                  k++;
                  const seq = c.split(',');
                  const change = (t: any, x: any, fin: any, h: any) => {
                    for (const o of seq) ops[o]!(t, x, fin, h);
                  };
                  const base: any = {
                    when: 'now',
                    host,
                    repeat,
                    yoyo,
                    repeatDelay: k % 3 ? 0 : 0.1,
                    nested: !(k % 2),
                    from,
                    stall: 20,
                    frame: [16.7, 20, 23.3][k % 3],
                    gap,
                    after,
                    extra,
                  };
                  const run = async (inside: boolean) => {
                    try {
                      return await played({ ...base }, change, inside);
                    } catch (e) {
                      errors.length = 0;
                      return {
                        thrown: String(e),
                        frame: '',
                        later: '',
                        ends: 0,
                        root: 0,
                        set: '',
                        after: '',
                        afterEnds: 0,
                        afterRoot: 0,
                        errs: 0,
                        t: '',
                      };
                    }
                  };
                  rows.push({
                    c,
                    h: base,
                    i: await run(true),
                    o: await run(false),
                  });
                }
  writeFileSync(
    process.env.OUT!,
    JSON.stringify(rows, (k, v) => (v === Infinity ? 'inf' : v))
  );
}, 900000);
