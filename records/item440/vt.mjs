// Stands in for vitest: the clock is stubbed before GSAP loads.
let now = 1_700_000_000_000;
Date.now = () => now;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.HTMLElement ??= class {};
export const errors = [];
globalThis.reportError = (e) => errors.push(String(e));
export const clock = (ms) => {
  now += ms;
};
export const vi = {
  stubGlobal: (k, v) => {
    globalThis[k] = v;
  },
};
let all = Promise.resolve();
export const test = (n, a, b) => {
  all = all.then(() => (typeof a === 'function' ? a : b)());
  clearTimeout(t);
  t = setTimeout(
    () =>
      all.then(
        () => (process.exitCode = 0),
        (e) => {
          console.error('FAILED', e);
          process.exit(2);
        }
      ),
    0
  );
};
let t;
process.on('uncaughtException', (e) => {
  console.error('UNCAUGHT', e);
  process.exit(3);
});
