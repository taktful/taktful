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
const changes: Record<string, (t: any, x: any, fin?: any, h?: any) => void> = {
  // literal seeks: the length isn't read between the change and the seek
  'r0,seek.3': (t) => t.repeat(0).seek(0.3),
  'r0,seek.3s': (t) => t.repeat(0).seek(0.3, true),
  'r0,tt.3f': (t) => t.repeat(0).totalTime(0.3, false),
  'r0,seek.12': (t) => t.repeat(0).seek(0.12),
  'r1,seek.6': (t) => t.repeat(1).seek(0.6),
  'r1,seek.7': (t) => t.repeat(1).seek(0.7),
  'r9,seekHere': (t) => {
    const n = t.totalTime();
    t.repeat(9).totalTime(n);
  },
  'r9,seek1.7': (t) => t.repeat(9).seek(1.7),
  'r9,seekHere,r0': (t) => {
    const n = t.totalTime();
    t.repeat(9).totalTime(n);
    t.repeat(0);
  },
  'r9,pp': (t) => t.repeat(9).pause().play(),
  'r9,pp,r0': (t) => t.repeat(9).pause().play().repeat(0),
  'pa,r0': (t) => t.pause().repeat(0),
  'pa,r0,pl': (t) => t.pause().repeat(0).play(),
  'pa,to,r0': (t, x) => add(t.pause(), x).repeat(0),
  'pa,to,r0,pl': (t, x) => add(t.pause(), x).repeat(0).play(),
  'pa,to,r1,pl': (t, x) => add(t.pause(), x).repeat(1).play(),
  'pa,y0,pl': (t) => t.pause().yoyo(false).play(),
  'y0,pp': (t) => t.yoyo(false).pause().play(),
  'y1,pp': (t) => t.yoyo(true).pause().play(),
  'dur,r0': (t) => {
    t.getChildren(false)[0].duration(0.5);
    t.repeat(0);
  },
  'r0,dur': (t) => {
    t.repeat(0);
    t.getChildren(false)[0].duration(0.5);
  },
  'nto,r0': (t, x) => {
    add(t.getChildren(false, false, true)[0] ?? t, x).repeat();
    t.repeat(0);
  },
  'set,r0': (t, x) => t.set(x, { v: 7 }).repeat(0),
  'r0,set': (t, x) => t.repeat(0).set(x, { v: 7 }),
  'set,y0': (t, x) => t.set(x, { v: 7 }).yoyo(false),
  'y0,set': (t, x) => t.yoyo(false).set(x, { v: 7 }),
  rd0: (t) => t.repeatDelay(0),
  'rd0,r1': (t) => t.repeatDelay(0).repeat(1),
  'rd0,y0': (t) => t.repeatDelay(0).yoyo(false),
  'rd.05,y0': (t) => t.repeatDelay(0.05).yoyo(false),
  'to,rm,r0': (t, x) => {
    add(t, x);
    t.remove(t.recent());
    t.repeat(0);
  },
  'to,rm,y0': (t, x) => {
    add(t, x);
    t.remove(t.recent());
    t.yoyo(false);
  },
  'r0,y0': (t) => t.repeat(0).yoyo(false),
  'r2,y0': (t) => t.repeat(2).yoyo(false),
  'r2,to': (t, x) => add(t.repeat(2), x),
  'r1,y1': (t) => t.repeat(1).yoyo(true),
  'fin,r0': (t, _x, f) => {
    f();
    t.repeat(0);
  },
  'to,fin,r0': (t, x, f) => {
    add(t, x);
    f();
    t.repeat(0);
  },
  'r1,fin,r0': (t, _x, f) => {
    t.repeat(1);
    f();
    t.repeat(0);
  },
  'r1,pp,fin,r0': (t, _x, f) => {
    t.repeat(1).pause().play();
    f();
    t.repeat(0);
  },
  'y0,fin': (t, _x, f) => {
    t.yoyo(false);
    f();
  },
  'y0,y1': (t) => {
    const y = t.yoyo();
    t.yoyo(!y).yoyo(y);
  },
  'r0,rev': (t) => t.repeat(0).reverse(),
  'r0,rev,pl': (t) => t.repeat(0).reverse().play(),
  'y0,rev,pl': (t) => t.yoyo(false).reverse().play(),
  'r0,kill': (t) => t.repeat(0).kill(),
  'r0,clear': (t) => t.repeat(0).clear(),
  'r0,ts0': (t) => t.repeat(0).timeScale(0),
  'y0,ts2': (t) => t.yoyo(false).timeScale(2),
  'ts2,y0': (t) => t.timeScale(2).yoyo(false),
  'y0,start': (t) => t.yoyo(false).startTime(t.startTime() + 0.1),
  'y0,delay': (t) => t.yoyo(false).delay(0.1),
  'y0,inval': (t) => t.yoyo(false).invalidate(),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  r0: (t) => t.repeat(0),
  r1: (t) => t.repeat(1),
};
const played = async (h: any, change: any, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    longer = false;
  const set = [false, false, false];
  const act = () => {
    const b = timeline.totalDuration();
    state.finish();
    change(timeline, x[2], () => state.finish());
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
    onComplete: () => void ends++,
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
    for (const host of [null, true, false, 'end'])
      for (const repeat of [1, 2, 3, 4])
        for (const yoyo of [true, false])
          for (const repeatDelay of [0, 0.1])
            for (const nested of [false, true])
              for (const from of ['child', 'call', 'onRepeat'])
                for (const stall of [20, 350]) {
                  const refresh = k % 5 === 4,
                    after = ['rev', 'to', 'pp'][k % 3],
                    frame = [23.3, 20][k++ % 7 === 6 ? 1 : 0];
                  const h = {
                    host,
                    repeat,
                    yoyo,
                    repeatDelay,
                    nested,
                    from,
                    stall,
                    frame,
                    refresh,
                    after,
                  };
                  rows.push({
                    c,
                    ...{ h },
                    i: await played(h, changes[c], true),
                    o: await played(h, changes[c], false),
                  });
                }
  writeFileSync(
    process.env.OUT!,
    JSON.stringify(rows, (k, v) => (v === Infinity ? 'inf' : v))
  );
}, 900000);
