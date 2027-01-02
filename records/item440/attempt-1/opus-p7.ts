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
const changes: Record<string, (t: any, x: any, fin?: any, h?: any) => void> = {
  r0: (t) => t.repeat(0),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  r1: (t) => t.repeat(1),
  'r-1': (t) => t.repeat(Math.max(0, t.repeat() - 1)),
  'r0,y1': (t) => t.repeat(0).yoyo(true),
  'r1,y1': (t) => t.repeat(1).yoyo(true),
  'r0,to0': (t, x) => add(t.repeat(0), x, 0),
  'to0,y0': (t, x) => add(t, x, 0).yoyo(false),
  'r1,to0': (t, x) => add(t.repeat(1), x, 0),
  'r0,set': (t, x) => t.repeat(0).set(x, { v: 7 }),
  'call,y0': (t) => t.call(() => {}).yoyo(false),
  'kid.kill,r0': (t) => {
    kid(t).kill();
    t.repeat(0);
  },
  'remove,none': (t) => {
    t.remove(kid(t));
  },
  'kid.dur.5,y0': (t) => {
    kid(t).duration(0.5);
    t.yoyo(false);
  },
  'kid.ts2,y0': (t) => {
    kid(t).timeScale(2);
    t.yoyo(false);
  },
  'pause,y0': (t) => t.pause().yoyo(false),
  'r0,pause': (t) => t.repeat(0).pause(),
  'y0,ts2': (t) => t.yoyo(false).timeScale(2),
  'rd0,r0': (t) => t.repeatDelay(0).repeat(0),
  'r0,fin': (t, x, fin) => {
    t.repeat(0);
    fin();
  },
  'killtweens,r0': (t, x, f, h) => {
    gsap.killTweensOf(h.x0);
    t.repeat(0);
  },
  'clear,r0': (t) => {
    t.clear();
    t.repeat(0);
  },
  'clear,to,r0': (t, x) => {
    t.clear();
    add(t, x).repeat(0);
  },
  'y0,y1': (t) => {
    const y = t.yoyo();
    t.yoyo(!y);
    t.totalDuration();
    t.yoyo(y);
  },
};
const AF: Record<string, (t: any, x: any, s: any) => void> = {
  play: (t) => t.play(),
  resume: (t) => t.pause().resume(),
  restart: (t) => t.restart(),
  rev: (t) => t.reverse(),
  'rev,play': (t) => t.reverse().play(),
  prog1: (t) => t.progress(1),
  tprog1: (t) => t.totalProgress(1),
  seek0: (t) => t.seek(0).play(),
  seekmid: (t) => t.time(0.15),
  tend: (t) => t.totalTime(t.totalDuration()),
  fin: (t, x, s) => s.finish(),
  'fin,play': (t, x, s) => {
    s.finish();
    t.pause().play();
  },
  rep2: (t) => t.repeat(2),
  'yoyo!': (t) => t.yoyo(!t.yoyo()),
  inval: (t) => t.invalidate().pause().play(),
  ts2: (t) => t.timeScale(2),
  set: (t, x) => t.set(x[2], { v: 9 }),
  to0: (t, x) => add(t, x[2], 0),
  call: (t) => t.call(() => {}),
  'to,pp': (t, x) => {
    t.pause();
    add(t, x[2]);
    t.play();
  },
  'pp,to': (t, x) => {
    t.pause().play();
    add(t, x[2]);
  },
  start: (t) => t.startTime(t.startTime() + 0.05),
  'pause,late': (t) => {
    t.pause();
    gsap.delayedCall(0.1, () => t.play());
  },
  'rest,rev': (t) => t.restart().reverse(),
  tweenTo: (t) => t.tweenTo(0, { duration: 0.1 }),
  kidadd: (t, x) => {
    gsap.timeline().add(t);
  },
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
  const rows: any[] = [];
  let k = 0;
  for (const c of Object.keys(changes))
    for (const host of [null, true, 'end'])
      for (const repeat of [1, 2])
        for (const yoyo of [true, false])
          for (const repeatDelay of [0, 0.1])
            for (const from of ['child', 'call', 'onRepeat'])
              for (const after of Object.keys(AF)) {
                const nested = !!(k & 1),
                  stall = [20, 350][(k >> 1) % 2],
                  frame = [23.3, 20][k++ % 5 === 4 ? 1 : 0],
                  gap = [30, 1, 30][k % 3],
                  when = 'now';
                const h = () =>
                  ({
                    when,
                    host,
                    repeat,
                    yoyo,
                    repeatDelay,
                    nested,
                    from,
                    stall,
                    frame,
                    after,
                    gap,
                  }) as any;
                rows.push({
                  c,
                  h: h(),
                  i: await played(h(), changes[c], true),
                  o: await played(h(), changes[c], false),
                });
              }
  writeFileSync(
    process.env.OUT!,
    JSON.stringify(rows, (k, v) => (v === Infinity ? 'inf' : v))
  );
}, 900000);
