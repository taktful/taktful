// Importing gsap.ts wraps kill() on GSAP's timelines and tweens (to record
// kills, see gsap.ts). A wrapper already there, someone else's, is kept:
// gsap.ts calls what kill() resolved to on that prototype. Its own file,
// so the wrappers below come before gsap.ts is first imported.
import { gsap } from 'gsap';
import { expect, test } from 'vitest';

const calls: string[] = [];
for (const [name, proto] of [
  ['timeline', gsap.core.Timeline.prototype],
  ['tween', gsap.core.Tween.prototype],
] as const) {
  const { kill } = proto;
  proto.kill = function (this: gsap.core.Animation, ...args: unknown[]) {
    calls.push(name);
    return (kill as (...a: unknown[]) => gsap.core.Animation).apply(this, args);
  } as typeof proto.kill;
}

test('a kill() wrapper on Timeline or Tween from before the import is kept', async () => {
  await import('../src/gsap.ts');
  const model = { v: 0 };
  const timeline = gsap.timeline().to(model, { v: 1, duration: 1 });
  const tween = gsap.to(model, { v: 2, duration: 1 });
  calls.length = 0;
  timeline.kill();
  tween.kill();
  expect(calls).toEqual(['timeline', 'tween']);
});
