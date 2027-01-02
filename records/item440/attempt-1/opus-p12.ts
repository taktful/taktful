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
const changes: Record<string, (t: any, x: any, fin?: any) => void> = {
  r0: (t) => t.repeat(0),
  r1: (t) => t.repeat(1),
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  'r0,to': (t, x) => add(t.repeat(0), x),
  'r1,to': (t, x) => add(t.repeat(1), x),
  'to,r0': (t, x) => add(t, x).repeat(0),
  'to,r1': (t, x) => add(t, x).repeat(1),
  'to,r2': (t, x) => add(t, x).repeat(2),
  'to,y0': (t, x) => add(t, x).yoyo(false),
  'to,r0,y0': (t, x) => add(t, x).repeat(0).yoyo(false),
  'to@0,r0': (t, x) => add(t, x, 0).repeat(0),
  'to@0,r1': (t, x) => add(t, x, 0).repeat(1),
  'r1,to,r0': (t, x) => add(t.repeat(1), x).repeat(0),
  'r0,pp': (t) => t.repeat(0).pause().play(),
  'r1,pp': (t) => t.repeat(1).pause().play(),
  'pp,r0': (t) => t.pause().play().repeat(0),
  'r9,r0': (t) => t.repeat(9).repeat(0),
  'to,r0,pp': (t, x) => add(t, x).repeat(0).pause().play(),
};
for (const k of Object.keys(changes)) delete changes[k];
const root = (t: any) => gsap.globalTimeline.add(t, t.startTime());
const pre: Record<string, (t: any) => void> = {
  '': () => {},
  'PP ': (t) => t.pause().play(),
  'P ': (t) => t.pause(),
  'R ': root,
};
const cuts: Record<string, (t: any, x: any) => void> = {
  y0: (t) => t.yoyo(false),
  y1: (t) => t.yoyo(true),
  r0: (t) => t.repeat(0),
  r1: (t) => t.repeat(1),
  'to,r0': (t, x) => add(t, x).repeat(0),
  'r1,to': (t, x) => add(t.repeat(1), x),
};
const post: Record<string, (t: any) => void> = {
  '': () => {},
  '+play': (t) => t.play(),
  '+root': root,
  '+root+pp': (t) => {
    root(t);
    t.pause().play();
  },
  '+pp+root': (t) => {
    t.pause().play();
    root(t);
  },
  '+pp': (t) => t.pause().play(),
};
for (const a in pre)
  for (const b in cuts)
    for (const c in post)
      changes[a + b + c] = Object.assign(
        (t: any, x: any) => {
          cuts[b]!(t, x);
          post[c]!(t);
        },
        { pre: pre[a] }
      ) as any;
const played = async (h: any, change: any, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    longer = false;
  const set = [false, false, false];
  const act = () => {
    const b = timeline.totalDuration();
    (change as any).pre(timeline);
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
    repeatDelay: h.repeatDelay,
    onRepeat: by('onRepeat'),
    onComplete: () => void ends++,
  });
  const from = { v: 2 },
    to = { v: 1, ease: 'none', immediateRender: false };
  const child = { ...to, onComplete: by('child') };
  timeline.fromTo(x[0]!, from, { ...to, duration: 0.3 });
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
  if (h.host !== null)
    gsap
      .timeline({ smoothChildTiming: h.host })
      .add(timeline)
      .to({}, { duration: 9 });
  const state = timelineHandle(timeline);
  void state.finished.then(() => (set[0] = true));
  const pic = () => x.map(({ v }) => +v.toFixed(3)).join(' ');
  for (let i = 0; i < 250 && !called; i++)
    tick(i % 3 === 1 ? h.stall : h.frame);
  if (!inside) act();
  const lateC = !called && inside;
  const frame = pic();
  for (let i = 0; i < +(process.env.GAP ?? 30); i++) {
    tick(h.frame);
    if (i % 10 === 0) await settle();
  }
  await settle();
  const got: any = {
    late: lateC,
    frame,
    later: pic(),
    ends,
    root: gsap.globalTimeline.getChildren(false).length,
    set: set.map(Number).join(''),
    longer,
  };
  const E0 = errors.length;
  const af = process.env.AF ?? 'pp';
  if (af === 'fin') state.finish();
  else if (af === 'rev') timeline.reverse();
  else if (af === 'to')
    timeline.to(x[2], { v: 9, duration: +(process.env.DUR ?? 0.1) });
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
  for (const c of Object.keys(changes))
    for (const host of [null])
      for (const repeat of [1, 2, 3, 4])
        for (const yoyo of [true, false])
          for (const repeatDelay of [0, 0.1])
            for (const nested of [false, true])
              for (const from of ['child', 'call', 'onRepeat'])
                for (const stall of [20, 350])
                  for (const frame of [20, 23.3]) {
                    const h = {
                      host,
                      repeat,
                      yoyo,
                      repeatDelay,
                      nested,
                      from,
                      stall,
                      frame,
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
