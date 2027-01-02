import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const H: any = {};
for (const v of ['main', 'cand'])
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const R = gsap.globalTimeline;
const turn = async () => {
  for (let i = 0; i < 20; i++) await null;
};
const tick = async (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
  await turn();
};
const ch: Record<string, (t: any) => void> = {
  none: () => {},
  r0: (t) => t.repeat(0),
  y0: (t) => t.yoyo(false),
  'rem,readd,r0': (t) => {
    const s = t.startTime();
    R.remove(t);
    R.add(t, s);
    t.repeat(0);
  },
  'r0,rem,readd': (t) => {
    const s = t.startTime();
    t.repeat(0);
    R.remove(t);
    R.add(t, s);
  },
  'r0,kill': (t) => {
    t.repeat(0);
    t.kill();
  },
  kill: (t) => t.kill(),
  'r0,pause': (t) => t.repeat(0).pause(),
  'r0,restart': (t) => t.repeat(0).restart(),
  'r0,seek': (t) => {
    t.repeat(0);
    t.time(0.1);
  },
  'r0,remove': (t) => {
    t.repeat(0);
    R.remove(t);
  },
  'y0,throw': (t) => {
    t.yoyo(false);
    throw new Error('x');
  },
};
const run = async (
  v: string,
  f: any,
  inside: boolean,
  ms: number,
  stall: number,
  repeat: number,
  yoyo: boolean
) => {
  R.clear();
  errors.length = 0;
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false;
  const w: string[] = [];
  let h: any;
  const act = () => {
    h.finish();
    f(t);
  };
  const t: any = gsap.timeline({
    repeat,
    yoyo,
    onComplete: () => {
      ends++;
    },
  });
  t.fromTo(
    x[0],
    { v: 2 },
    { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
  );
  t.fromTo(
    x[1],
    { v: 2 },
    {
      v: 1,
      duration: 0.2,
      ease: 'none',
      immediateRender: false,
      onComplete: () => {
        if (called) return;
        called = true;
        if (inside) act();
      },
    },
    0
  );
  h = H[v](t);
  h.finished.then(
    () => w.push('ok'),
    (e: any) => w.push('rej:' + String(e).slice(0, 20))
  );
  for (let i = 0; i < 90 && !called; i++) await tick(i % 3 === 1 ? stall : ms);
  if (!inside) {
    try {
      act();
    } catch (e) {
      errors.push(String(e));
    }
  }
  await turn();
  const a = x.map((o) => +o.v.toFixed(3)).join(' '),
    w0 = w.join() || 'pending',
    e0 = ends;
  for (let i = 0; i < 21; i++) await tick();
  return [
    `${a} > ${x.map((o) => +o.v.toFixed(3)).join(' ')}`,
    `${e0},${ends}`,
    `${w0}>${w.join() || 'pending'}`,
    errors.length,
  ];
};
test('w', async () => {
  gsap.ticker.wake();
  await tick();
  const C: any = {},
    seen = new Map();
  for (const [k, f] of Object.entries(ch))
    for (const stall of [20, 350])
      for (const repeat of [1, 3])
        for (const yoyo of [true, false]) {
          const m = await run('main', f, true, 20, stall, repeat, yoyo),
            o = await run('main', f, false, 20, stall, repeat, yoyo),
            co = await run('cand', f, false, 20, stall, repeat, yoyo),
            c = await run('cand', f, true, 20, stall, repeat, yoyo);
          ['pic', 'ends', 'waiter', 'errs'].forEach((q, i) => {
            const key =
              m[i] === c[i]
                ? c[i] === o[i]
                  ? 'same'
                  : 'same, not outside'
                : c[i] === o[i]
                  ? 'TO OUTSIDE'
                  : m[i] === o[i]
                    ? 'BROKEN'
                    : 'moved';
            C[q + ' ' + key] = (C[q + ' ' + key] ?? 0) + 1;
            if (co[i] !== o[i])
              C['outside changed'] = (C['outside changed'] ?? 0) + 1;
          });
          if (repeat === 1 && yoyo)
            console.log(
              k.padEnd(13),
              stall,
              '| main',
              m.join(' ; '),
              '| out',
              o.join(' ; '),
              '| cand',
              c.join(' ; ')
            );
        }
  console.log(C);
});
