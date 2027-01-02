let now = 1700000000000;
Date.now = () => now;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.HTMLElement ??= class {};
const errors = [];
globalThis.reportError = (e) => errors.push(String(e));
const { gsap } = await import('gsap');
const { timelineHandle } = await import('../src/v-main.ts');
const R = gsap.globalTimeline;
const tick = (ms = 20) => {
  now += ms;
  gsap.ticker.tick();
};
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
gsap.ticker.wake();
tick();
async function run(inside, kind, stall, defer = false) {
  R.clear();
  errors.length = 0;
  const x = [{ v: 0 }, { v: 0 }];
  let called = false,
    ends = 0,
    settled = false,
    marker = 0;
  const trace = [],
    pending = [];
  const snap = (where) =>
    trace.push([
      where,
      ends,
      t.parent === R ? 'root' : 'off',
      +t.time().toFixed(3),
      +t.totalTime().toFixed(3),
    ]);
  const complete = () => {
    ends++;
    marker = 5;
    trace.push(['complete']);
  };
  const t = gsap.timeline({
    repeat: 1,
    yoyo: true,
    onComplete() {
      if (defer) pending.push(complete);
      else complete();
    },
  });
  let h;
  const act = () => {
    h.finish();
    snap('finish');
    if (kind === 'readd') {
      const s = t.startTime();
      R.remove(t);
      R.add(t, s);
      snap('readd');
    }
    t.repeat(0);
    snap('repeat');
    if (kind === 'kill') {
      t.kill();
      snap('kill');
    }
    if (kind === 'branch') {
      marker = ends ? 7 : 9;
      snap('branch');
    }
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
      onComplete() {
        if (called) return;
        called = true;
        if (inside) act();
      },
    },
    0
  );
  h = timelineHandle(t);
  h.finished.then(() => {
    settled = true;
  });
  for (let i = 0; i < 90 && !called; i++) tick(i % 3 === 1 ? stall : 20);
  if (!inside) act();
  for (const f of pending.splice(0)) f();
  const pic = () => x.map((o) => +o.v.toFixed(3)).join(' ');
  const frame = pic();
  for (let i = 0; i < 21; i++) tick();
  await settle();
  return {
    frame,
    final: pic(),
    ends,
    settled,
    root: t.parent === R,
    marker,
    errors: errors.length,
    trace,
  };
}
for (const stall of [20, 350]) {
  for (const kind of ['plain', 'readd', 'kill', 'branch']) {
    console.log(
      JSON.stringify({
        stall,
        kind,
        inside: await run(true, kind, stall),
        outside: await run(false, kind, stall),
      })
    );
  }
}
// An intentionally favorable model: complete the real GSAP seek outside the
// draw, deferring only author's onComplete until the remaining calls return.
// It tests event deferral, not an adapter candidate or a stop-rule proof.
console.log(
  JSON.stringify({
    model: 'defer author callback only',
    ordinary: await run(false, 'branch', 20),
    deferred: await run(false, 'branch', 20, true),
  })
);
gsap.ticker.sleep();
