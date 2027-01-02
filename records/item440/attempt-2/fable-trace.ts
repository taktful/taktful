import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const H: any = {};
for (const v of ['main'])
  H[v] = (await import(`../src/v-${v}.ts`)).timelineHandle;
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const R = gsap.globalTimeline;
const run = (stall: number, adapter: boolean) => {
  R.clear();
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    s: any;
  const st = (l: string) =>
    console.log(
      `   ${l}: ends ${ends} parent ${t.parent === R ? 'root' : t.parent} _act ${t._act} _lock ${t._lock} _tTime ${t._tTime} _time ${t._time} tDur ${t._tDur} x ${x.map((o) => o.v).join(' ')}`
    );
  const t: any = gsap.timeline({
    repeat: 1,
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
        st('before');
        adapter ? s.finish() : t.totalProgress(1);
        st('after finish');
      },
    },
    0
  );
  t.to(
    {},
    {
      duration: 0.1,
      onUpdate: () =>
        called &&
        console.log('   (later child drawn, take _time', t._time, ')'),
    },
    0.2
  );
  if (adapter) s = H.main(t);
  for (let i = 0; i < 90 && !called; i++) tick(i % 3 === 1 ? stall : 20);
  st('draw returned');
  tick();
  st('next frame');
};
test('b', () => {
  gsap.ticker.wake();
  tick();
  for (const adapter of [false, true])
    for (const stall of [20, 350]) {
      console.log(`== adapter ${adapter} stall ${stall}`);
      run(stall, adapter);
    }
});
