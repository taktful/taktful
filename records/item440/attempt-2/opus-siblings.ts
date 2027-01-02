import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const VS = (process.env.VS ?? 'cand').split(',');
const H: any = {};
for (const v of ['main', ...VS])
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const run = (handle: any, c: any, inside: boolean) => {
  gsap.globalTimeline.clear();
  clock(20);
  gsap.ticker.tick();
  const n: Record<string, number> = {};
  const hit = (k: string) => () => {
    n[k] = (n[k] ?? 0) + 1;
  };
  const x = Array.from({ length: 6 }, () => ({ v: 0 }));
  let called = false,
    s: any;
  const act = () => {
    s.finish();
    c.change(t);
  };
  const cb = () => {
    hit('cb')();
    if (called) return;
    called = true;
    if (inside) act();
  };
  const t: any = gsap.timeline({
    repeat: c.repeat,
    yoyo: c.yoyo,
    repeatDelay: c.rd,
    onComplete: hit('END'),
  });
  const tw = (i: number, d: number, at: number, name: string) =>
    t.fromTo(
      x[i],
      { v: 2 },
      {
        v: 1,
        duration: d,
        ease: 'none',
        immediateRender: false,
        onStart: hit(name + 'S'),
        onComplete: hit(name + 'C'),
      },
      at
    );
  tw(0, 0.3, 0, 'a');
  tw(1, 0.2, 0, 'b');
  t.call(hit('call1'), [], 0.19);
  t.fromTo(
    x[2],
    { v: 2 },
    {
      v: 1,
      duration: 0.2,
      ease: 'none',
      immediateRender: false,
      onComplete: cb,
    },
    0
  );
  tw(3, 0.2, 0, 'd');
  tw(4, 0.05, 0.19, 'e');
  t.call(hit('call2'), [], 0.2);
  t.call(hit('call3'), [], 0.28);
  t.add(
    gsap
      .timeline({ onComplete: hit('nestC') })
      .to(x[5], { v: 1, duration: 0.2 }),
    0
  );
  if (c.host) {
    const h = gsap
      .timeline({ smoothChildTiming: true })
      .add(t)
      .to({}, { duration: 9 });
    if (c.hh) handle(h);
  }
  s = handle(t);
  for (let i = 0; i < 200 && !called; i++) {
    clock(i % 3 === 1 ? c.stall : 20);
    gsap.ticker.tick();
  }
  if (!inside) act();
  for (let i = 0; i < 30; i++) {
    clock(20);
    gsap.ticker.tick();
  }
  return n;
};
test('sib', () => {
  const sum: any = {};
  const ex: any = {};
  let rows = 0;
  for (const [cn, change] of Object.entries({
    none: () => {},
    r0: (t: any) => t.repeat(0),
    y0: (t: any) => t.yoyo(false),
    kill: (t: any) => t.kill(),
  }))
    for (const repeat of [1, 2, 3, 4])
      for (const yoyo of [false, true])
        for (const rd of [0, 0.1])
          for (const stall of [20, 120, 350, 700])
            for (const host of [0, 1, 2]) {
              rows++;
              const c = {
                change,
                repeat,
                yoyo,
                rd,
                stall,
                host: host > 0,
                hh: host > 1,
              };
              const m = run(H.main, c, true),
                o = run(H.main, c, false);
              for (const v of VS) {
                const k = run(H[v], c, true);
                for (const key of new Set([
                  ...Object.keys(m),
                  ...Object.keys(o),
                  ...Object.keys(k),
                ])) {
                  const [a, b, d] = [m[key] ?? 0, o[key] ?? 0, k[key] ?? 0];
                  const w =
                    d === a
                      ? ''
                      : d === b
                        ? 'toOutside'
                        : a === b
                          ? 'BROKEN'
                          : Math.abs(d - b) > Math.abs(a - b)
                            ? 'AWAY'
                            : 'moved';
                  if (w) {
                    const q = `${v} ${w} ${key}`;
                    sum[q] = (sum[q] ?? 0) + 1;
                    if (w !== 'toOutside')
                      (ex[`${v} ${w}`] ??= []).push(
                        `${key} ${cn} r${repeat} ${yoyo ? 'yoyo' : ''} rd${rd} stall${stall} host${host}: main ${a} out ${b} ${v} ${d}`
                      );
                  }
                }
              }
            }
  console.log(rows, sum);
  for (const [k, e] of Object.entries(ex) as any)
    console.log(
      k,
      e.length,
      '\n  ' +
        e
          .filter((_: any, i: number) => i % Math.ceil(e.length / 8) === 0)
          .join('\n  ')
    );
  if (errors.length) console.log('errors', errors.length);
});
