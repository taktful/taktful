import { test, clock } from '../vt.mjs';
import { gsap } from 'gsap';
const H: any = {};
for (const v of ['main', 'cand'])
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const tick = async () => {
  clock(20);
  gsap.ticker.tick();
  for (let i = 0; i < 20; i++) await null;
};
const run = async (v: string, inside: boolean, vars: any) => {
  gsap.globalTimeline.clear();
  const x = { v: 0 },
    y = { v: 0 },
    z = { v: 0 };
  let n = 0,
    ends = 0,
    called = false,
    h: any;
  const act = () => {
    h.finish();
    t.to(y, { v: 5, duration: 0.2, ease: 'none' });
  };
  const t: any = gsap.timeline({
    ...vars,
    onComplete: () => {
      ends++;
    },
  });
  t.fromTo(
    z,
    { v: 2 },
    { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
  ).add(
    gsap.timeline({ repeat: 1, yoyo: true }).fromTo(
      x,
      { v: 2 },
      {
        v: 1,
        duration: 0.3,
        ease: 'none',
        immediateRender: false,
        onComplete: () => {
          if (++n !== 2) return;
          called = true;
          if (inside) act();
        },
      }
    ),
    0
  );
  h = H[v](t);
  for (let i = 0; i < 90 && !called; i++) await tick();
  if (!inside) act();
  if (true) await Promise.resolve();
  const at = [x.v, z.v].map((q) => q.toFixed(2));
  x.v = z.v = 0;
  const s: string[] = [];
  for (let i = 0; i < 80; i++) {
    await tick();
    const q = x.v.toFixed(2) + '/' + z.v.toFixed(2);
    if (s.at(-1) !== q) s.push(q);
  }
  return `ended at ${at}, after reset x: ${s.slice(0, 5)}… (${s.length} values), y ${y.v}, ends ${ends}`;
};
test('l', async () => {
  gsap.ticker.wake();
  await tick();
  for (const vars of [
    { repeat: 2, yoyo: true },
    { repeat: 4, yoyo: true },
    { repeat: 3, repeatDelay: 0.1 },
  ]) {
    console.log(JSON.stringify(vars));
    for (const [l, v, i] of [
      ['main', 'main', true],
      ['out', 'main', false],
      ['cand', 'cand', true],
    ] as const)
      console.log('  ', l, await run(v, i, vars));
  }
});
