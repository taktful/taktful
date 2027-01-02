import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
const H = (await import(`../src/v-x.ts`)).timelineHandle;
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const R = gsap.globalTimeline;
test('c', () => {
  gsap.ticker.wake();
  tick();
  const x = [{ v: 0 }, { v: 0 }];
  let ends = 0,
    called = false,
    s: any;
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
        try {
          s.finish();
        } catch (e: any) {
          console.log('finish threw', e?.stack ?? e);
        }
        console.log(
          'after finish',
          ends,
          x.map((o) => o.v)
        );
      },
    },
    0
  );
  s = H(t);
  globalThis.reportError = (e: any) => console.log('REPORT', e?.stack ?? e);
  for (let i = 0; i < 90 && !called; i++) tick(20);
  console.log(
    'returned',
    ends,
    x.map((o) => o.v),
    t.parent === R
  );
});
