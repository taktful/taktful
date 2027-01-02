// Plain public calls. Prints main / outside / branch for each fixed case.
import { test, clock } from '../vt.mjs';
import { gsap } from 'gsap';
const V: Record<string, any> = {
  main: (await import('../src/v-main.ts')).timelineHandle,
  x: (await import('../src/v-x.ts')).timelineHandle,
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
  'C2 finish, yoyo(false), host.timeScale(2) 120 ms': {
    host: true,
    yoyo: true,
    stall: 120,
    change: (t, h) => {
      t.yoyo(false);
      h.timeScale(2);
    },
  },
  'C3 finish, repeat(0), host.time(host.time()) 350 ms': {
    host: true,
    yoyo: true,
    stall: 350,
    change: (t, h) => {
      t.repeat(0);
      h.time(h.time());
    },
  },
  'D2 finish, yoyo(false), tweenTo(0.1) 350 ms': {
    yoyo: true,
    stall: 350,
    change: (t) => {
      t.yoyo(false);
      t.tweenTo(0.1, { duration: 0.1 });
    },
  },
  'E finish, repeat(0), restart()': {
    yoyo: true,
    change: (t) => {
      t.repeat(0);
      t.restart();
    },
  },
  'E2 finish, repeat(0), seek(0.1)': {
    yoyo: true,
    change: (t) => {
      t.repeat(0);
      t.seek(0.1);
    },
  },
  'E3 finish, repeat(0), reverse()': {
    yoyo: true,
    change: (t) => {
      t.repeat(0);
      t.reverse();
    },
  },
  'E4 finish, repeat(0), .to() added': {
    yoyo: true,
    change: (t, h, x) => {
      t.repeat(0);
      t.to(x[0], { v: 5, duration: 0.1 });
    },
  },
  'E5 finish, repeat(3)': {
    yoyo: true,
    change: (t) => {
      t.repeat(3);
    },
  },
  'E6 finish, yoyo(false), timeScale(2), child.pause() (Sol r4)': {
    repeat: 3,
    yoyo: true,
    change: (t) => {
      t.timeScale(0.5);
      t.getChildren(false)[0].pause();
      t.yoyo(false);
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
  let away = 0,
    mainAway = 0;
  for (const [k, c] of Object.entries(cases)) {
    const m = run(V.main, c, true),
      o = run(V.main, c, false),
      x = run(V.x, c, true);
    if (m !== o) mainAway++;
    if (x !== o) away++;
    console.log(k);
    console.log('   main   ', m, m === o ? '' : '  <> outside');
    console.log('   outside', o);
    console.log('   x      ', x, x === o ? '' : '  <> outside');
  }
  console.log(
    'cases',
    Object.keys(cases).length,
    'away from outside: main',
    mainAway,
    'prototype',
    away
  );
});
