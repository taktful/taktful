// Reduced handle-level experiment, not proof about public action responses.
let now = 1700000000000;
Date.now = () => now;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.HTMLElement ??= class {};
const errors = [];
globalThis.reportError = (e) => errors.push(String(e));
const { gsap } = await import('gsap');
const { timelineHandle } = await import('../src/v-main.ts');
const tick = (ms = 20) => {
  now += ms;
  gsap.ticker.tick();
};
const turn = () => new Promise((resolve) => setImmediate(resolve));
const cases = [
  ['yoyo', { repeat: 1, yoyo: true }, (t) => t.yoyo(false), false],
  ['repeat', { repeat: 2, yoyo: true }, (t) => t.repeat(1), false],
  ['yoyo+later', { repeat: 1, yoyo: true }, (t) => t.yoyo(false), true],
  ['repeat+later', { repeat: 2 }, (t) => t.repeat(1), true],
];
const rows = [];
for (const stall of [20, 350])
  for (const [name, vars, cut, later] of cases)
    for (const deferred of [false, true]) {
      gsap.globalTimeline.clear().resume();
      gsap.ticker.wake();
      tick();
      const x = { v: 0 },
        y = { v: 0 };
      let called = false,
        ends = 0,
        cutDone = false;
      const t = gsap
        .timeline({
          ...vars,
          onComplete: () => {
            ends++;
          },
        })
        .fromTo(
          x,
          { v: 0 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete() {
              if (called) return;
              called = true;
              h.finish();
              if (deferred)
                h.finished.then(() => {
                  cut(t);
                  cutDone = true;
                });
              else {
                cut(t);
                cutDone = true;
              }
            },
          }
        );
      const h = timelineHandle(t);
      for (let i = 0; i < 6; i++) {
        tick();
        await turn();
      }
      for (let i = 0; i < 50 && !called; i++) {
        tick(i === 0 ? stall : 20);
        await turn();
      }
      const shown = [];
      const show = () => {
        let v = +x.v.toFixed(3);
        if (v !== shown.at(-1)) shown.push(v);
      };
      show();
      for (let i = 0; i < 10; i++) {
        tick();
        await turn();
        show();
      }
      if (later) t.to(y, { v: 5, duration: 0.1, ease: 'none' });
      for (let i = 0; i < 30; i++) {
        tick();
        await turn();
        show();
      }
      rows.push({ stall, name, deferred, cutDone, shown, added: y.v, ends });
    }
console.log(JSON.stringify({ rows, errors }));
gsap.ticker.sleep();
