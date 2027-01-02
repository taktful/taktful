// Plain public calls. Prints main / outside / branch for each fixed case.
import { test, clock } from '../vt.mjs';
import { gsap } from 'gsap';
const V: Record<string, any> = {
  main: (await import('../src/v-main.ts')).timelineHandle,
  head: (await import('../src/v-head.ts')).timelineHandle,
  ...(process.env.X
    ? {
        [process.env.X]: (await import(`../src/v-${process.env.X}.ts`))
          .timelineHandle,
      }
    : {}),
};
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
type C = {
  host?: boolean;
  hostHandle?: boolean;
  repeat?: number;
  yoyo?: boolean;
  stall?: number;
  inner?: boolean;
  change: (t: any, h: any, x: any) => void;
};
const cases: Record<string, C> = {
  'A1 host with handle: finish, yoyo(false)': {
    host: true,
    hostHandle: true,
    yoyo: true,
    change: (t) => t.yoyo(false),
  },
  'A1c host without handle: finish, yoyo(false)': {
    host: true,
    yoyo: true,
    change: (t) => t.yoyo(false),
  },
  'A2 finish, exportRoot, yoyo(false)': {
    yoyo: true,
    change: (t) => {
      gsap.exportRoot();
      t.yoyo(false);
    },
  },
  'A3 finish, added to a new timeline, yoyo(false)': {
    yoyo: true,
    change: (t) => {
      gsap.timeline().add(t).to({}, { duration: 5 });
      t.yoyo(false);
    },
  },
  'A4 added to a new timeline, finish, yoyo(false)': {
    yoyo: true,
    pre: (t) =>
      gsap.timeline({ smoothChildTiming: true }).add(t).to({}, { duration: 5 }),
    change: (t) => t.yoyo(false),
  } as any,
  'A5 finish, exportRoot with another take on the root, yoyo(false)': {
    yoyo: true,
    other: true,
    change: (t) => {
      gsap.exportRoot();
      t.yoyo(false);
    },
  } as any,
  'B1 finish, child.restart, yoyo(true)': {
    change: (t) => {
      t.getChildren(false)[0].restart();
      t.yoyo(true);
    },
    inner: true,
  },
  'B2 finish, yoyo(true), child.restart': {
    change: (t) => {
      t.yoyo(true);
      t.getChildren(false)[0].restart();
    },
    inner: true,
  },
  'B3 finish, tween.resetTo, repeat(1) of 2': {
    repeat: 2,
    yoyo: true,
    change: (t) => {
      t.getChildren(false)[0].resetTo('v', 3);
      t.repeat(1);
    },
    inner: true,
  },
  'B4 as B3, child ends in the middle': {
    repeat: 2,
    yoyo: true,
    change: (t) => {
      t.getChildren(false)[0].resetTo('v', 3);
      t.repeat(1);
    },
  },
  'C finish, yoyo(false), host.time(host.time()) 120 ms': {
    host: true,
    yoyo: true,
    stall: 120,
    change: (t, h) => {
      t.yoyo(false);
      h.time(h.time());
    },
  },
  'D finish, repeat(0), tweenTo(0.1)': {
    yoyo: true,
    change: (t) => {
      t.repeat(0);
      t.tweenTo(0.1, { duration: 0.1 });
    },
  },
};
const run = (handle: any, c: C, inside: boolean) => {
  gsap.globalTimeline.clear();
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false;
  let s: any, h: any;
  const act = () => {
    (c as any).pre?.(t);
    s.finish();
    c.change(t, h, x);
  };
  const cb = () => {
    if (called) return;
    called = true;
    if (inside) act();
  };
  const t: any = gsap.timeline({
    repeat: c.repeat ?? 1,
    yoyo: !!c.yoyo,
    onComplete: () => {
      ends++;
    },
  });
  t.fromTo(
    x[0],
    { v: 2 },
    { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
  );
  if (c.inner)
    t.add(
      gsap.timeline({ repeat: 1, yoyo: true }).fromTo(
        x[1],
        { v: 2 },
        {
          v: 1,
          duration: 0.15,
          ease: 'none',
          onComplete: cb,
          immediateRender: false,
        }
      ),
      0
    );
  else
    t.fromTo(
      x[1],
      { v: 2 },
      {
        v: 1,
        duration: 0.2,
        ease: 'none',
        onComplete: cb,
        immediateRender: false,
      },
      0
    );
  if (c.host) {
    h = gsap
      .timeline({ smoothChildTiming: true })
      .add(t)
      .to({}, { duration: 9 });
    if (c.hostHandle) handle(h);
  }
  s = handle(t);
  if ((c as any).other)
    handle(gsap.timeline({ repeat: 9 }).to({}, { duration: 1 }));
  for (let i = 0; i < 90 && !called; i++)
    tick(i % 3 === 1 ? (c.stall ?? 20) : 20);
  if (!inside) act();
  const p = () => x.map((o) => +o.v.toFixed(3)).join(' ');
  const f = p(),
    e0 = ends,
    r0 = gsap.globalTimeline.getChildren(false).length;
  tick();
  const n = p(),
    r1 = gsap.globalTimeline.getChildren(false).length;
  for (let i = 0; i < 29; i++) tick();
  const l = gsap.globalTimeline
    .getChildren(false)
    .map((c: any) => (c === t ? 'take' : c === h ? 'host' : c.constructor.name))
    .join();
  return `frame ${f} | next ${n} | +30 ${p()} | onComplete ${e0} then ${ends} | root ${r0}, ${r1} then [${l}] paused ${t.paused()}`;
};
test('repro', () => {
  gsap.ticker.wake();
  tick();
  for (const [k, c] of Object.entries(cases)) {
    console.log(k);
    console.log('   main   ', run(V.main, c, true));
    console.log('   outside', run(V.main, c, false));
    for (const v of Object.keys(V).slice(1))
      console.log(`   ${v.padEnd(7)}`, run(V[v], c, true));
  }
});
