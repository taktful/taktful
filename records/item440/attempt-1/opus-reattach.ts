import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const H: any = {};
for (const v of ['main', 'mainb', 'head', 'headb'])
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const R = gsap.globalTimeline;
const ch: Record<string, (t: any) => void> = {
  none: () => {},
  y0: (t) => t.yoyo(false),
  r0: (t) => t.repeat(0),
  'y0,readd': (t) => {
    t.yoyo(false);
    R.add(t, t.startTime());
  },
  'readd,r0': (t) => {
    R.add(t, t.startTime());
    t.repeat(0);
  },
  'rem,readd,r0': (t) => {
    const s = t.startTime();
    R.remove(t);
    R.add(t, s);
    t.repeat(0);
  },
  'r0,to,readd': (t) => {
    const s = t.startTime();
    t.repeat(0).to({}, { duration: 0.1 });
    R.add(t, s);
  },
  'y0,pause,play': (t) => t.yoyo(false).pause().play(),
  'y0,throw': (t) => {
    t.yoyo(false);
    throw new Error('x');
  },
  'readd,y0,throw': (t) => {
    R.add(t, t.startTime());
    t.yoyo(false);
    throw new Error('x');
  },
  kill: (t) => {
    t.repeat(0);
    t.kill();
  },
};
const run = (
  vs: string[],
  f: any,
  inside: boolean,
  nested: boolean,
  repeat: number,
  stall: number,
  later: string
) => {
  R.clear();
  errors.length = 0;
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    s: any[] = [];
  const act = () => {
    s[s.length - 1].finish();
    f(t);
  };
  const t: any = gsap.timeline({
    repeat,
    yoyo: true,
    onComplete: () => {
      ends++;
    },
  });
  t.fromTo(
    x[0],
    { v: 2 },
    { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
  );
  const c = {
    v: 1,
    duration: 0.2,
    ease: 'none',
    immediateRender: false,
    onComplete: () => {
      if (called) return;
      called = true;
      if (inside) act();
    },
  };
  t.add(
    nested
      ? gsap.timeline().fromTo(x[1], { v: 2 }, c)
      : gsap.fromTo(x[1], { v: 2 }, c),
    0
  );
  s = vs.map((v) => H[v](t));
  for (let i = 0; i < 90 && !called; i++) tick(i % 3 === 1 ? stall : 20);
  if (!inside)
    try {
      act();
    } catch (e) {
      errors.push(String(e));
    }
  const p = () => x.map((o) => +o.v.toFixed(3)).join(' ');
  const a = p(),
    e = ends;
  tick();
  const b = p();
  if (later === 'pp') t.pause().play();
  if (later === 'to') t.to({}, { duration: 0.1 });
  if (later === 'readd') R.add(t, t.startTime());
  for (let i = 0; i < 20; i++) tick();
  return [
    a,
    b,
    p(),
    e,
    ends,
    R.getChildren(false).length,
    errors.length,
    t.parent === R,
  ];
};
test('par', () => {
  gsap.ticker.wake();
  tick();
  const N = [
    'frame',
    'next',
    'last',
    'ends',
    'endsAll',
    'root',
    'errs',
    'parent',
  ];
  const tot: any = {};
  for (const vs of [
    ['head'],
    ['head', 'headb'],
    ['main', 'head'],
    ['head', 'main'],
  ]) {
    const C: any = {};
    let n = 0;
    for (const [k, f] of Object.entries(ch))
      for (const nested of [false, true])
        for (const repeat of [1, 3])
          for (const stall of [20, 120, 350])
            for (const later of ['none', 'pp', 'to', 'readd']) {
              const mv = vs.length === 1 ? ['main'] : ['main', 'mainb'];
              const m = run(mv, f, true, nested, repeat, stall, later),
                o = run(mv, f, false, nested, repeat, stall, later),
                r = run(vs, f, true, nested, repeat, stall, later);
              n++;
              N.forEach((q, i) => {
                const e = (z: any) => JSON.stringify(z[i]);
                if (e(m) !== e(o) && e(o) === e(r))
                  C[q + '+'] = (C[q + '+'] ?? 0) + 1;
                if (e(m) === e(o) && e(r) !== e(o)) {
                  C[q + '-'] = (C[q + '-'] ?? 0) + 1;
                  if (C[q + '-'] < 4)
                    console.log(
                      'BROKEN',
                      vs.join('+'),
                      q,
                      k,
                      { nested, repeat, stall, later },
                      'main',
                      m.join(),
                      'out',
                      o.join(),
                      'head',
                      r.join()
                    );
                }
              });
            }
    console.log(vs.join('+'), n, C);
  }
});
