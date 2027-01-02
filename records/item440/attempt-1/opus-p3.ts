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
const changes: Record<string, (t: any, x: any, fin?: any, h?: any) => void> = {
  'r0,prog1': (t) => t.repeat(0).progress(1),
  'r0,tprog1': (t) => t.repeat(0).totalProgress(1),
  'y0,prog1': (t) => t.yoyo(false).progress(1),
  'y1,tprog1': (t) => t.yoyo(true).totalProgress(1),
  'y0,time': (t) => t.yoyo(false).time(t.duration()),
  'r0,restart': (t) => t.repeat(0).restart(),
  'r0,inval': (t) => t.repeat(0).invalidate(),
  'inval,r0': (t) => t.invalidate().repeat(0),
  'y1,inval': (t) => t.yoyo(true).invalidate(),
  'kid.start,r0': (t) => {
    kid(t).startTime(0.1);
    t.repeat(0);
  },
  'r0,kid.start': (t) => {
    t.repeat(0);
    kid(t).startTime(0.1);
  },
  'kid.start,y0': (t) => {
    kid(t).startTime(0.1);
    t.yoyo(false);
  },
  'kid.start9,r0': (t) => {
    kid(t).startTime(0.5);
    t.repeat(0);
  },
  'kid.delay,r0': (t) => {
    kid(t).delay(0.05);
    t.repeat(0);
  },
  'kid.ts-1,r0': (t) => {
    kid(t).timeScale(-1);
    t.repeat(0);
  },
  'kid.rev,y0': (t) => {
    kid(t).reverse();
    t.yoyo(false);
  },
  'kid.pause,r0': (t) => {
    kid(t).pause();
    t.repeat(0);
  },
  'kid.pause,y0': (t) => {
    kid(t).pause();
    t.yoyo(false);
  },
  'kid.kill,r0': (t) => {
    kid(t).kill();
    t.repeat(0);
  },
  'kid.kill,y0': (t) => {
    kid(t).kill();
    t.yoyo(false);
  },
  'kid.ts2,r0': (t) => {
    kid(t).timeScale(2);
    t.repeat(0);
  },
  'kid.dur.1,r0': (t) => {
    kid(t).duration(0.1);
    t.repeat(0);
  },
  'kid.dur.1,y0': (t) => {
    kid(t).duration(0.1);
    t.yoyo(false);
  },
  'kid.rep1,r0': (t) => {
    kid(t).repeat(1);
    t.repeat(0);
  },
  'shift,r0': (t) => {
    t.shiftChildren(0.1);
    t.repeat(0);
  },
  'shift,y0': (t) => {
    t.shiftChildren(0.1);
    t.yoyo(false);
  },
  't.dur,r0': (t) => t.duration(0.6).repeat(0),
  'r0,t.dur': (t) => t.repeat(0).duration(0.6),
  't.tdur,y0': (t) => t.totalDuration(1).yoyo(false),
  'ts.5,r0': (t) => t.timeScale(0.5).repeat(0),
  'r0,ts.5': (t) => t.repeat(0).timeScale(0.5),
  'ts-1,r0': (t) => t.timeScale(-1).repeat(0),
  'write,r0': (t, x) => {
    x.v = 8;
    t.repeat(0);
  },
  'writeA,r0': (t, x, _f, h) => {
    h.x0.v = 8;
    t.repeat(0);
  },
  'writeA,y0': (t, x, _f, h) => {
    h.x0.v = 8;
    t.yoyo(false);
  },
  'writeA,y1': (t, x, _f, h) => {
    h.x0.v = 8;
    t.yoyo(true);
  },
  'setA,r0': (t, x, _f, h) => {
    gsap.set(h.x0, { v: 8 });
    t.repeat(0);
  },
  'setA,y0': (t, x, _f, h) => {
    gsap.set(h.x0, { v: 8 });
    t.yoyo(false);
  },
  'toA,r0': (t, x, _f, h) => {
    gsap.to(h.x0, { v: 8, duration: 0.1 });
    t.repeat(0);
  },
  'toA,y0': (t, x, _f, h) => {
    gsap.to(h.x0, { v: 8, duration: 0.1, overwrite: true });
    t.yoyo(false);
  },
  'to0,r0': (t, x) => add(t, x, 0).repeat(0),
  'to0,y0': (t, x) => add(t, x, 0).yoyo(false),
  'to0,y1': (t, x) => add(t, x, 0).yoyo(true),
  'to.25,r0': (t, x) => add(t, x, 0.25).repeat(0),
  'r0,to.25': (t, x) => add(t.repeat(0), x, 0.25),
  'y0,to0': (t, x) => add(t.yoyo(false), x, 0),
  'rd.3,r0': (t) => t.repeatDelay(0.3).repeat(0),
  'rd.3,y0': (t) => t.repeatDelay(0.3).yoyo(false),
  'r0,rd.3': (t) => t.repeat(0).repeatDelay(0.3),
  'y1,rd.05': (t) => t.yoyo(true).repeatDelay(0.05),
  'r0,r3': (t) => {
    const n = t.repeat();
    t.repeat(0).repeat(n);
  },
  'r0,r3y': (t) => {
    const n = t.repeat();
    t.repeat(0).totalDuration();
    t.repeat(n).yoyo(!t.yoyo());
  },
  'pause,r0,resume': (t) => t.pause().repeat(0).resume(),
  'y1,pause': (t) => t.yoyo(true).pause(),
  'move,r0': (t) => {
    gsap.timeline().add(t);
    t.repeat(0);
  },
  'r0,move': (t) => {
    t.repeat(0);
    gsap.timeline().add(t);
  },
  'y0,move': (t) => {
    t.yoyo(false);
    gsap.timeline().add(t);
  },
  'y0,root': (t) => {
    t.yoyo(false);
    gsap.globalTimeline.add(t, t.startTime());
  },
  'tweenTo,r0': (t) => {
    t.tweenTo(0.1, { duration: 0.1 });
    t.repeat(0);
  },
  'addPause,r0': (t) => {
    t.addPause(0.2);
    t.repeat(0);
  },
  'addPause,y0': (t) => {
    t.addPause(0.2);
    t.yoyo(false);
  },
  'r0,start-': (t) => t.repeat(0).startTime(t.startTime() - 0.1),
  'y1,start+': (t) => t.yoyo(true).startTime(t.startTime() + 0.1),
  'r0,y!': (t) => t.repeat(0).yoyo(!t.yoyo()),
  'r1,y!': (t) => t.repeat(1).yoyo(!t.yoyo()),
  r0: (t) => t.repeat(0),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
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
  const frame = pic();
  for (let i = 0; i < 30; i++) {
    tick(h.frame);
    if (i % 10 === 0) await settle();
  }
  await settle();
  const got: any = {
    frame,
    later: pic(),
    ends,
    root: gsap.globalTimeline.getChildren(false).length,
    set: set.map(Number).join(''),
    longer,
    vals: vals.n,
  };
  // what a later call does with it
  const E0 = errors.length;
  const af = process.env.AF ?? 'pp';
  if (af === 'rev') timeline.reverse();
  else if (af === 'to') timeline.to(x[2], { v: 9, duration: 0.1 });
  else if (af === 'restart') timeline.restart();
  else if (af === 'play') timeline.play();
  else if (af === 'seek') timeline.totalTime(timeline.totalDuration());
  else if (af === 'prog') timeline.progress(1);
  else timeline.pause().play();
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
    for (const when of ['now', 'complete', 'twice'])
      for (const host of [null, true, false, 'end', 'deep'])
        for (const repeat of [1, 2, 3])
          for (const yoyo of [true, false])
            for (const repeatDelay of [0, 0.1])
              for (const nested of [false, true])
                for (const from of ['child', 'call', 'onRepeat']) {
                  const after = ['rev', 'to', 'pp'][k % 3],
                    stall = [20, 350][(k >> 1) % 2],
                    frame = [23.3, 20][k++ % 5 === 4 ? 1 : 0];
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
