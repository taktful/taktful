let now = 1e6;
Date.now = () => now;
const errors = [];
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.HTMLElement ??= class {};
globalThis.reportError = (e) => errors.push(String(e));
const { gsap } = await import('gsap');
const { writeFileSync } = await import('node:fs');
const { timelineHandle } = await import(`../src/v-${process.env.V}.ts`);
const tick = (ms = 20) => {
  now += ms;
  gsap.ticker.tick();
};
const test = (_, f) => f();
const cuts = {
  y0: (t) => t.yoyo(false),
  r0: (t) => t.repeat(0),
  y1: (t) => t.yoyo(true),
  dur: (t) => t.duration(0.1),
  none: () => {},
};
await test('probe', async () => {
  gsap.ticker.wake();
  tick();
  const out = [];
  for (const c of Object.keys(cuts))
    for (const host of [false, true])
      for (const repeat of [1, 2, 3])
        for (const yoyo of [true, false])
          for (const from of ['onRepeat', 'onUpdate']) {
            const got = {};
            for (const inside of [true, false]) {
              gsap.globalTimeline.clear();
              errors.length = 0;
              const x = { v: 0 },
                other = { v: 0 };
              let called = false,
                threw = '',
                ends = 0,
                n = 0,
                settled = false;
              const act = () => {
                state.finish();
                cuts[c](tween);
              };
              const by = (f) => () => {
                if (f !== from || called || (f === 'onUpdate' && ++n < 4))
                  return;
                called = true;
                if (inside) act();
              };
              const tween = gsap.fromTo(
                x,
                { v: 2 },
                {
                  v: 1,
                  duration: 0.3,
                  ease: 'none',
                  repeat,
                  yoyo,
                  onRepeat: by('onRepeat'),
                  onUpdate: by('onUpdate'),
                  onComplete: () => void ends++,
                }
              );
              if (host)
                gsap
                  .timeline({ smoothChildTiming: true })
                  .add(tween)
                  .to({}, { duration: 9 });
              const state = timelineHandle(tween);
              void state.finished.then(() => (settled = true));
              gsap.to(other, { v: 1, duration: 0.5, ease: 'none' });
              let throws = 0;
              const go = () => {
                try {
                  tick(23.3);
                } catch (e) {
                  throws++;
                  threw = String(e);
                }
              };
              for (let i = 0; i < 200 && !called; i++) go();
              if (!inside) act();
              for (let i = 0; i < 30; i++) go();
              await new Promise((r) => setTimeout(r));
              got[inside ? 'in' : 'out'] = {
                v: +x.v.toFixed(3),
                other: +other.v.toFixed(3),
                ends,
                settled,
                throws,
                threw,
                page: [...errors],
                root: gsap.globalTimeline.getChildren(false).includes(tween),
              };
            }
            out.push({ c, host, repeat, yoyo, from, ...got });
          }
  writeFileSync(process.env.OUT, JSON.stringify(out));
});
