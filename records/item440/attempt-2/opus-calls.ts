// The failing finish-in-draw shapes: main / outside / candidate.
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
const run = async (
  v: string,
  inside: boolean,
  every: boolean,
  repeat: number,
  stall: number,
  f: (t: any, h: any, n: number) => void,
  o: any = {}
) => {
  R.clear();
  errors.length = 0;
  await tick();
  const log: string[] = [];
  const x = { v: 0 },
    y = { v: 0 };
  let n = 0,
    due = 0,
    h: any;
  const act = () => {
    h.finish();
    f(t, h, n);
  };
  const t: any = gsap.timeline({
    repeat,
    ...o.vars,
    onComplete: () => {
      log.push('END');
      if (o.ownThrows) throw new Error('own');
    },
  });
  t.fromTo(
    x,
    { v: 2 },
    {
      v: 1,
      duration: 0.3,
      ease: 'none',
      immediateRender: false,
      onComplete: () => {
        n++;
        if (!every && n !== (o.at ?? 1)) return;
        if (inside) act();
        else due++;
      },
    }
  );
  if (o.host)
    gsap
      .timeline({ smoothChildTiming: true })
      .to({}, { duration: 0.05 })
      .add(t)
      .to({}, { duration: 30 });
  h = H[v](t);
  h.finished.then(() => log.push('ok'));
  const shown: string[] = [];
  for (let i = 0; i < 70; i++) {
    await tick(i === 6 ? stall : 20);
    if (!inside)
      while (due) {
        due--;
        try {
          act();
        } catch (e) {
          errors.push(String(e));
        }
        await turn();
      }
    if (log.length || n) shown.push(x.v.toFixed(2));
  }
  return `${log.join()} n${n} errs${errors.length} root${R.getChildren(false).includes(t) ? 1 : 0} first ${shown.slice(0, 3)} last ${shown.at(-1)}`;
};
const cases: [string, boolean, number, any, any?][] = [
  ['finish by every call', true, 1, () => {}],
  ['same, repeatRefresh', true, 1, () => {}, { vars: { repeatRefresh: true } }],
  ['same, repeat 3', true, 3, () => {}, { vars: { repeatRefresh: true } }],
  ['restart', false, 1, (t: any) => t.restart()],
  ['totalTime(0.1)', false, 1, (t: any) => t.totalTime(0.1)],
  ['reverse', false, 1, (t: any) => t.reverse()],
  ['kill', false, 1, (t: any) => t.kill()],
  ['cancel', false, 1, (t: any, h: any) => h.cancel()],
  [
    'repeat(0).totalProgress(1)',
    false,
    1,
    (t: any) => t.repeat(0).totalProgress(1),
  ],
  ['pause, own throws', false, 1, (t: any) => t.pause(), { ownThrows: true }],
  [
    'repeat(0), then(finish), host',
    false,
    1,
    (t: any, h: any) => {
      t.repeat(0);
      void t.then(() => h.finish());
    },
    { at: 2, host: true },
  ],
];
test('c', async () => {
  gsap.ticker.wake();
  for (const [k, e, r, f, o] of cases)
    for (const stall of [20, 350]) {
      const a = await run('main', true, e, r, stall, f, o),
        b = await run('main', false, e, r, stall, f, o),
        c = await run('cand', true, e, r, stall, f, o);
      console.log(
        `${k} ${stall}: ${c === b ? (a === b ? 'same' : 'TO OUTSIDE') : a === b ? 'BROKEN' : a === c ? 'as main' : 'NEITHER'}\n  main ${a}\n  out  ${b}\n  cand ${c}`
      );
    }
});
