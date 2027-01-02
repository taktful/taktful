import { writeFileSync, appendFileSync } from 'node:fs';
let now = 1e6;
Date.now = () => now;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.HTMLElement ??= class {};
globalThis.reportError = (e) => {
  throw e;
};
const { gsap } = await import('gsap');
const { timelineHandle } = await import(`../src/v-${process.argv[2]}.ts`);
gsap.config({ autoSleep: 0 });
const tick = (ms = 20) => {
  now += ms;
  gsap.ticker.tick();
};
gsap.ticker.wake();
tick();
const turn = () => new Promise((r) => setImmediate(r));
const add = (t, x) => t.to(x, { v: 5, duration: 0.1, ease: 'none' });
const changes = {
  r0: (t) => t.repeat(0),
  r1: (t) => t.repeat(1),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  'r2,to': (t, x) => add(t.repeat(2), x),
  'r1,y1': (t) => t.repeat(1).yoyo(true),
  'r9,seek': (t) => {
    const n = t.totalTime();
    t.repeat(9).totalTime(n);
  },
  'r9,seek,r0': (t) => {
    const n = t.totalTime();
    t.repeat(9).totalTime(n);
    t.repeat(0);
  },
  'y1,pp': (t) => t.yoyo(true).pause().play(),
  'duration,r0': (t) => {
    t.getChildren(false)[0].duration(0.5);
    t.repeat(0);
  },
  'r0,duration': (t) => {
    t.repeat(0);
    t.getChildren(false)[0].duration(0.5);
  },
  'speed,r0': (t) => {
    t.getChildren(false)[0].timeScale(0.5);
    t.repeat(0);
  },
  'reversedChild,r0': (t) => {
    t.getChildren(false)[0].duration(0.5).reversed(true);
    t.repeat(0);
  },
  'r0,reversedChild': (t) => {
    t.repeat(0);
    t.getChildren(false)[0].duration(0.5).reversed(true);
  },
  'negativeSpeed,r0': (t) => {
    t.getChildren(false)[0].timeScale(-0.5);
    t.repeat(0);
  },
  'y0,invalidate': (t) => t.yoyo(false).invalidate(),
  'y0,reverse,play': (t) => t.yoyo(false).reverse().play(),
  'y0,start': (t) => t.yoyo(false).startTime(t.startTime() + 0.1),
  'y0,start,seek': (t) => {
    t.yoyo(false).startTime(t.startTime() + 0.1);
    t.totalTime(t.totalTime());
  },
  'y0,start,seekSilent': (t) => {
    t.yoyo(false).startTime(t.startTime() + 0.1);
    t.totalTime(t.totalTime(), true);
  },
  'start,seek,y0': (t) => {
    t.startTime(t.startTime() + 0.1);
    t.totalTime(t.totalTime());
    t.yoyo(false);
  },
  'y0,start,seek,finish': (t, x, f) => {
    t.yoyo(false).startTime(t.startTime() + 0.1);
    t.totalTime(t.totalTime());
    f();
  },
  'y0,delay,seek': (t) => {
    t.yoyo(false).delay(0.1);
    t.totalTime(t.totalTime());
  },
  'y0,start,seek,pause': (t) => {
    t.yoyo(false).startTime(t.startTime() + 0.1);
    t.totalTime(t.totalTime());
    t.pause();
  },
};
const run = async (inside, change, how) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }];
  let called = false,
    ends = 0;
  const set = [false, false, false];
  const act = () => {
    h.finish();
    change(t, x[2], () => h.finish());
    void timelineHandle(t).finished.then(() => (set[1] = true));
    void t.then(() => void (set[2] = true));
  };
  const by = (f) => () => {
    if (called || f !== how.from) return;
    called = true;
    if (inside) act();
  };
  const t = gsap.timeline({
    repeat: how.repeat,
    yoyo: how.yoyo,
    repeatDelay: how.delay,
    onRepeat: by('repeat'),
    onComplete: () => ends++,
    onReverseComplete: () => ends++,
  });
  const to = { v: 1, ease: 'none', immediateRender: false };
  t.fromTo(x[0], { v: 2 }, { ...to, duration: 0.3 });
  const child = {
    ...to,
    onComplete: by('child'),
    onReverseComplete: by('child'),
  };
  t.add(
    how.nested
      ? gsap
          .timeline({ repeat: 1, yoyo: true })
          .fromTo(x[1], { v: 2 }, { ...child, duration: 0.15 })
      : gsap.fromTo(x[1], { v: 2 }, { ...child, duration: 0.2 }),
    0
  );
  t.call(by('call'), [], 0.14);
  if (how.host !== null)
    gsap
      .timeline({ smoothChildTiming: how.host })
      .add(t)
      .to({}, { duration: 9 });
  const h = timelineHandle(t);
  void h.finished.then(() => (set[0] = true));
  const pic = () => x.map((x) => +x.v.toFixed(3)).join(' ');
  for (let i = 0; i < 250 && !called; i++) tick(i % 3 === 1 ? how.stall : 20);
  if (!inside) act();
  const frame = pic();
  for (let i = 0; i < 30; i++) tick();
  await turn();
  const out = {
    frame,
    later: pic(),
    ends,
    root: gsap.globalTimeline.getChildren(false).length,
    settled: set.join(),
    called,
  };
  // A normal later resume of an already ended take.
  t.pause().play();
  for (let i = 0; i < 15; i++) tick();
  await turn();
  out.after = pic();
  out.afterEnds = ends;
  return out;
};
const path = `out/grid-${process.argv[2]}.jsonl`;
writeFileSync(path, '');
let rows = 0;
for (const [name, change] of Object.entries(changes))
  for (const host of [null, true, false])
    for (const repeat of [1, 2, 3, 4])
      for (const yoyo of [true, false])
        for (const delay of [0, 0.1])
          for (const nested of [false, true])
            for (const from of ['child', 'call', 'repeat'])
              for (const stall of [20, 350]) {
                const how = { host, repeat, yoyo, delay, nested, from, stall };
                const i = await run(true, change, how),
                  o = await run(false, change, how);
                appendFileSync(
                  path,
                  JSON.stringify({ name, how, i, o }) + '\n'
                );
                rows++;
              }
gsap.ticker.sleep();
console.log(process.argv[2], rows);
