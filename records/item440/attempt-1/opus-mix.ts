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
const gg = (t: any) => nth(t, 1)?.getChildren?.(false)[0];
const isTl = (a: any) => !!a && a !== gsap.globalTimeline;
Object.assign(ops, {
  gdur: (t: any) => gg(t)?.duration(0.05),
  gdurl: (t: any) => gg(t)?.duration(0.12),
  gkill: (t: any) => gg(t)?.kill(),
  ginv: (t: any) => gg(t)?.invalidate(),
  gst: (t: any) => gg(t)?.startTime(0.04),
  gts: (t: any) => gg(t)?.timeScale(2),
  gprog: (t: any) => gg(t)?.progress(0.5),
  gpause: (t: any) => gg(t)?.pause(),
  grev: (t: any) => gg(t)?.reverse(),
  gadd: (t: any, x: any) =>
    nth(t, 1)?.getChildren && nth(t, 1).to(x, { v: 4, duration: 0.05 }, 0),
  gaddb: (t: any, x: any, f: any, h: any) =>
    nth(t, 1)?.getChildren &&
    nth(t, 1).to(h.x[1], { v: 4, duration: 0.05 }, 0.02),
  gclear: (t: any) => nth(t, 1)?.clear?.(),
  gyo: (t: any) => nth(t, 1)?.yoyo?.(false),
  gkt: (t: any, x: any, f: any, h: any) => gsap.killTweensOf(h.x[1]),
  gcall: (t: any) => nth(t, 1)?.call?.(() => {}, [], 0),
  kyo: (t: any) => nth(t, 0)?.yoyo?.(true),
  ktt: (t: any) => nth(t, 0)?.totalTime(0.1),
  ktt0: (t: any) => nth(t, 1)?.totalTime(0),
  krst: (t: any) => nth(t, 0)?.restart(),
  kdel: (t: any) => nth(t, 1)?.delay(0.05),
  kres: (t: any) => nth(t, 0)?.resetTo?.('v', 3),
  krev0: (t: any) => nth(t, 0)?.revert(),
  shift: (t: any) => t.shiftChildren(0.05),
  clear: (t: any) => t.clear(),
  iter: (t: any) => t.iteration(1),
  time0: (t: any) => t.time(0),
  time1: (t: any) => t.time(0.1),
  seekE: (t: any) => t.seek(t.duration(), false),
  seekT: (t: any) => t.totalTime(t.totalDuration(), false),
  restart: (t: any) => t.restart(),
  kill: (t: any) => t.kill(),
  revert: (t: any) => t.revert(),
  apause: (t: any) => t.addPause(0.2),
  apauseE: (t: any) => t.addPause(),
  evr: (t: any) => t.eventCallback('onRepeat', null),
  evc: (t: any) => t.eventCallback('onComplete', null),
  rinf: (t: any) => t.repeat(-1),
  r1c: (t: any) => t.repeat(1),
  tsn: (t: any) => t.timeScale(-1),
  ts0: (t: any) => t.timeScale(0),
  ts1: (t: any) => t.timeScale(1),
  pausedAt: (t: any) => t.pause(0.1),
  rev: (t: any) => t.reverse(),
  tdur: (t: any) => t.totalDuration(0.3),
  rd: (t: any) => t.repeatDelay(0.05),
  ttT: (t: any) => t.tweenTo(0.1, { duration: 0.1 }),
  ra: (t: any) => gsap.globalTimeline.add(t, t.startTime()),
  rem: (t: any) => t.parent?.remove(t),
  hadd: (t: any) =>
    gsap.timeline({ smoothChildTiming: true }).add(t).to({}, { duration: 5 }),
  haddn: (t: any) => {
    const g = gsap.timeline();
    g.to({}, { duration: 5 });
    g.add(t, 0);
  },
  hend: (t: any) => gsap.timeline().add(t),
  exp: () => gsap.exportRoot(),
  hpause: (t: any) => isTl(t.parent) && t.parent.pause(),
  hplay: (t: any) => isTl(t.parent) && t.parent.pause().play(),
  hts: (t: any) => isTl(t.parent) && t.parent.timeScale(2),
  hto: (t: any) => isTl(t.parent) && t.parent.to({}, { duration: 1 }),
  hseek: (t: any) => isTl(t.parent) && t.parent.time(t.parent.time()),
  hfin: (t: any, x: any, f: any, h: any) => h.hs?.finish(),
  hkill: (t: any) => isTl(t.parent) && t.parent.kill(),
  set0: (t: any, x: any, f: any, h: any) => gsap.set(h.x[0], { v: 8 }),
  tw0: (t: any, x: any, f: any, h: any) =>
    gsap.to(h.x[0], { v: 8, duration: 0.1 }),
  tw1o: (t: any, x: any, f: any, h: any) =>
    gsap.to(h.x[1], { v: 8, duration: 0.1, overwrite: 'auto' }),
  tw0o: (t: any, x: any, f: any, h: any) =>
    gsap.to(h.x[0], { v: 8, duration: 0.1, overwrite: true }),
  tw2: (t: any, x: any) => gsap.to(x, { v: 8, duration: 0.1 }),
  tins: (t: any, x: any, f: any, h: any) =>
    t.to(h.x[0], { v: 9, duration: 0.05 }, 0.1),
  tins1: (t: any, x: any, f: any, h: any) =>
    t.to(h.x[1], { v: 9, duration: 0.05 }, 0.25),
  tfr: (t: any, x: any) => t.fromTo(x, { v: 3 }, { v: 4, duration: 0.1 }, 0.1),
  tset: (t: any, x: any, f: any, h: any) => t.set(h.x[0], { v: 7 }, 0.2),
  tkf: (t: any, x: any) =>
    t.to(
      x,
      {
        keyframes: [
          { v: 3, duration: 0.05 },
          { v: 6, duration: 0.05 },
        ],
      },
      0
    ),
  teach: (t: any) =>
    t.getChildren(false).forEach((c: any) => c.totalTime(c.totalTime())),
  ofin: (t: any, x: any, f: any, h: any) => h.os.finish(),
  ocut: (t: any, x: any, f: any, h: any) => {
    h.os.finish();
    h.o.repeat(0);
  },
  oadd: (t: any, x: any, f: any, h: any) => t.add(h.o, 0),
  throw: () => {
    throw new Error('x');
  },
  rf: (t: any) => t.render?.(t.totalTime(), true, true),
  prog1: (t: any) => t.totalProgress(1),
  prog0: (t: any) => t.progress(0),
});
const NEW = Object.keys(ops).slice(Object.keys(ops).indexOf('gdur'));
const AF: Record<string, (t: any, x: any, s: any) => void> = {
  none: () => {},
  tt: (t) => t.totalTime(t.totalDuration()),
  res: (t) => t.resume(),
  rep: (t) => t.repeat(t.repeat() + 1),
  yo: (t) => t.yoyo(!t.yoyo()),
  rst: (t) => t.restart(),
  seek: (t) => t.seek(0.1),
  set: (t, x) => t.set(x[2], { v: 9 }),
  to0: (t, x) => t.to(x[2], { v: 9, duration: 0.1 }, 0),
  pp: (t) => t.pause().play(),
  rev: (t) => t.reverse(),
  to: (t, x) => t.to(x[2], { v: 9, duration: 0.1 }),
  fin: (t, x, s) => s.finish(),
  ppto: (t, x) => t.pause().play().to(x[2], { v: 9, duration: 0.1 }),
};
const played = async (h: any, change: any, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }, { v: 0 }, { v: 0 }];
  let onEnd: any = null;
  let ends = 0,
    called = false,
    longer = false;
  const set = [false, false, false];
  const act = () => {
    const b = timeline.totalDuration();
    h.x0 = x[0];
    h.x = x;
    h.o = other;
    h.os = os;
    h.hs = hs;
    const go = () => change(timeline, x[2], () => state.finish(), h);
    for (const o of h.pre) ops[o]!(timeline, x[2], () => state.finish(), h);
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
    if (h.second)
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
    h.nested === 2
      ? gsap
          .timeline()
          .fromTo(x[1]!, from, { ...child, duration: 0.15 })
          .to(x[3]!, { v: 1, duration: 0.2, ease: 'none' }, 0)
      : h.nested === 3
        ? gsap
            .timeline({ repeat: 1 })
            .fromTo(x[1]!, from, { ...to, duration: 0.1 })
            .to(x[3]!, { ...child, duration: 0.15, ease: 'none' }, 0)
        : h.nested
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
  let hs: any = null;
  if (h.host !== null) {
    const g: any = gsap
      .timeline({ smoothChildTiming: h.host !== false })
      .add(timeline);
    if (h.host !== 'end') g.to({}, { duration: 9 });
    if (h.host === 'deep')
      gsap.timeline({ smoothChildTiming: true }).add(g).to({}, { duration: 9 });
  }
  const other: any = gsap
    .timeline({ repeat: 2, yoyo: true })
    .fromTo(x[4]!, from, { ...to, duration: 0.25 });
  const os = timelineHandle(other);
  if (h.hguard && timeline.parent !== gsap.globalTimeline)
    hs = timelineHandle(timeline.parent);
  const state = timelineHandle(timeline);
  void state.finished.then(() => (set[0] = true));
  const pic = () => x.map(({ v }) => +v.toFixed(3)).join(' ');
  for (let i = 0; i < 250 && !called; i++)
    tick(i % 3 === 1 ? h.stall : h.frame);
  if (!inside) {
    try {
      act();
    } catch (e) {
      errors.push(String(e));
    }
  }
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
    names: gsap.globalTimeline
      .getChildren(false)
      .map((c: any) =>
        c === timeline
          ? 'take'
          : c === other
            ? 'other'
            : c.constructor.name +
              ':' +
              (c.vars?.data ?? '') +
              '@' +
              c.totalDuration() +
              ':' +
              c.totalProgress()
      )
      .join(),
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
  if (process.env.SPEC) {
    const specs = JSON.parse(
      (await import('node:fs')).readFileSync(process.env.SPEC, 'utf8')
    );
    for (const sp of specs) {
      const seq = sp.c.split(',');
      const change = (t: any, x: any, fin: any, h: any) => {
        for (const o of seq) ops[o]!(t, x, fin, h);
      };
      const run = async (inside: boolean) => {
        try {
          return await played({ ...sp.h }, change, inside);
        } catch (e) {
          errors.length = 0;
          gsap.globalTimeline.clear();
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
      rows.push({ c: sp.c, h: sp.h, i: await run(true), o: await run(false) });
    }
  } else
    for (let k = 0; k < N; k++) {
      const n = 1 + Math.floor(rnd() * 3.5);
      const old = names.filter((o) => !NEW.includes(o));
      const any = () => pick(rnd() < 0.6 ? NEW : old);
      const seq = Array.from({ length: n }, any);
      seq.splice(Math.floor(rnd() * (n + 1)), 0, pick(cutters));
      if (rnd() < 0.15) seq.splice(Math.floor(rnd() * (n + 1)), 0, 'fin');
      const c = seq.join(',');
      const change = (t: any, x: any, fin: any, h: any) => {
        for (const o of seq) ops[o]!(t, x, fin, h);
      };
      const base = {
        pre: rnd() < 0.2 ? [any()] : [],
        second: rnd() < 0.5,
        hguard: rnd() < 0.3,
        when: pick(['now', 'now', 'now', 'complete', 'twice']),
        host: pick([null, null, null, true, false, 'end', 'deep']),
        repeat: pick([1, 1, 2, 3, 4]),
        yoyo: rnd() < 0.65,
        repeatDelay: pick([0, 0, 0.1, 0.05]),
        nested: pick([0, 1, 2, 3]),
        from: pick(['child', 'child', 'call', 'onRepeat']),
        stall: pick([20, 20, 120, 350]),
        frame: pick([16.7, 20, 23.3, 40]),
        gap: pick([0, 1, 12, 30]),
        after: pick(K),
        extra: pick(['', '', 'call0', 'endcall', 'stagger', 'gap', 'set0']),
      };
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(String(k)))
        continue;
      const run = async (inside: boolean) => {
        try {
          return await played({ ...base }, change, inside);
        } catch (e) {
          errors.length = 0;
          gsap.globalTimeline.clear();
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
      rows.push({ c, h: base, i: await run(true), o: await run(false) });
    }
  writeFileSync(
    process.env.OUT!,
    JSON.stringify(rows, (k, v) => (v === Infinity ? 'inf' : v))
  );
}, 900000);
