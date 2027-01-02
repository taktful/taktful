import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
import { timelineHandle } from '../src/v-main.ts';
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
const R = gsap.globalTimeline;
async function run(inside, stall, kill, listen) {
  R.clear();
  errors.length = 0;
  const x = [{ v: 0 }, { v: 0 }];
  let called = false,
    ends = 0,
    seen = -1,
    settled = false,
    first,
    frame;
  const t = gsap.timeline({
    repeat: 1,
    yoyo: true,
    ...(listen
      ? {
          onComplete: () => {
            ends++;
          },
        }
      : {}),
  });
  const act = () => {
    h.finish();
    t.repeat(0);
    seen = ends;
    queueMicrotask(() => {
      first = settled;
    });
    if (kill) t.kill();
  };
  const cb = () => {
    if (called) return;
    called = true;
    if (inside) act();
  };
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
      onComplete: cb,
    },
    0
  );
  const h = timelineHandle(t);
  void (async () => {
    await h.finished;
    settled = true;
  })();
  for (let i = 0; i < 90 && !called; i++) tick(i % 3 === 1 ? stall : 20);
  if (!called) throw Error('no callback');
  if (!inside) act();
  frame = x.map((z) => z.v);
  await new Promise((r) => setImmediate(r));
  const credit = listen ? seen : +first;
  const before = ends;
  t.to(x, { v: () => frame[0] - credit, duration: 0.1 }).restart();
  for (let i = 0; i < 20; i++) tick();
  console.log(
    [
      stall,
      listen ? 'callback' : 'promise',
      kill ? 'kill' : 'cut',
      inside ? 'in' : 'out',
      frame.join(','),
      seen,
      before,
      first,
      settled,
      x.map((z) => z.v).join(','),
      errors.length,
    ].join(' ')
  );
}
test('witness', async () => {
  gsap.ticker.wake();
  tick();
  console.log(
    'ms mode suffix where frame seen ends first settled later errors'
  );
  for (const stall of [20, 350])
    for (const listen of [true, false])
      for (const kill of [false, true])
        for (const inside of [true, false])
          await run(inside, stall, kill, listen);
});
