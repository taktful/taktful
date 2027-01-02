import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const H: any = {};
for (const v of (process.env.V ?? 'main').split(','))
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const R = gsap.globalTimeline;
const ch: Record<string, (t: any) => void> = {
  none: () => {},
  'repeat(0)': (t) => t.repeat(0),
  'yoyo(false)': (t) => t.yoyo(false),
  kill: (t) => t.kill(),
  'repeat(0),kill': (t) => {
    t.repeat(0);
    t.kill();
  },
  'rem,readd,repeat(0)': (t) => {
    const s = t.startTime();
    R.remove(t);
    R.add(t, s);
    t.repeat(0);
  },
  reverse: (t) => t.reverse(),
  remove: (t) => R.remove(t),
  pause: (t) => t.pause(),
  'repeat(5)': (t) => t.repeat(5),
  restart: (t) => t.restart(),
};
const run = async (
  v: string,
  f: any,
  inside: boolean,
  repeat: number,
  stall: number
) => {
  R.clear();
  errors.length = 0;
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    s: any,
    settled = false;
  const act = () => {
    s.finish();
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
  s = H[v](t);
  s.finished.then(() => {
    settled = true;
  });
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
  await new Promise((r) => setTimeout(r, 0));
  const w0 = settled;
  tick();
  const b = p();
  for (let i = 0; i < 20; i++) tick();
  await new Promise((r) => setTimeout(r, 0));
  return `${a}|${b}|${p()} ends ${e},${ends} waiter ${w0 ? 'S' : 'p'}${settled ? 'S' : 'p'} root ${t.parent === R ? 1 : 0} errs ${errors.length}`;
};
test('a', async () => {
  gsap.ticker.wake();
  tick();
  for (const repeat of (process.env.R ?? '1').split(',').map(Number))
    for (const stall of [20, 350])
      for (const [k, f] of Object.entries(ch)) {
        const out = await run('main', f, false, repeat, stall);
        const rows = [`outside ${out}`];
        for (const v of Object.keys(H))
          rows.push(`${v.padEnd(7)} ${await run(v, f, true, repeat, stall)}`);
        console.log(`== repeat ${repeat} stall ${stall} ${k}`);
        for (const r of rows)
          console.log(
            '   ' + r + (r.slice(8) === rows[0].slice(8) ? '' : '   <> outside')
          );
      }
});
