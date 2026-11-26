// @vitest-environment node
import { expect, test } from 'vitest';
import { duration, loop, repeat, spring, timeline, to } from '../src/index.ts';

// §6.11: durations are static, known without a page.

test('duration is computed without a DOM', () => {
  expect(typeof document).toBe('undefined');
  const box = { x: 0 };
  expect(duration(to(box, { x: 1 }))).toBe(500);
  expect(
    duration(to([box, box, box], { x: 1, duration: 100, stagger: 50 }))
  ).toBe(200);
  expect(
    duration(
      repeat(to(box, { x: 1, duration: 100 }), { iterations: 2.5, gap: 10 })
    )
  ).toBe(270);
  expect(duration(loop(to(box, { x: 1 })))).toBe(Infinity);
  const s = spring({ stiffness: 200, damping: 20 });
  expect(duration(to(box, { x: 1, ease: s }))).toBe(s.springDuration);
  const tl = timeline({ defaults: { duration: 200 } })
    .to(box, { x: 1 })
    .fromTo(box, { x: 0 }, { x: 2 }, '<+=50')
    .label('a')
    .to(box, { x: 3 }, 'a+=100');
  expect(duration(tl)).toBe(550);
});
