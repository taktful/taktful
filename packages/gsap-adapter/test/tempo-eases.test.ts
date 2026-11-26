import { gsap } from 'gsap';
import { expect, test } from 'vitest';
import { back, eases, elastic, spring } from '@taktful/tempo';
import { easeFromCss } from '@taktful/tempo/ease';
import {
  cssLinear,
  cssLinearEase,
  type CssLinearEaseName,
} from '@taktful/core';

// Tempo's ease factories (tempo SPEC §5.3.5) against GSAP and against
// cssLinear: back and elastic follow GSAP's formulas with GSAP's parameters,
// and easeFromCss reads what cssLinear writes.

const steps = 20_000;
const grid = Array.from({ length: steps + 1 }, (_, i) => i / steps);

function distance(
  a: (p: number) => number,
  b: (p: number) => number,
  between = false
): number {
  let d = 0;
  for (const p of grid) {
    if (between && (p === 0 || p === 1)) continue;
    d = Math.max(d, Math.abs(a(p) - b(p)));
  }
  return d;
}

test("back follows GSAP's back at overshoots 0.5, 1.70158 and 2", () => {
  for (const s of [0.5, 1.70158, 2])
    for (const kind of ['in', 'out', 'inOut'] as const)
      expect(
        distance(back(s, kind), gsap.parseEase(`back.${kind}(${s})`))
      ).toBeLessThanOrEqual(1e-15);
});

test("elastic follows GSAP's elastic between the ends, with GSAP's default periods", () => {
  for (const [a, p] of [
    [1, 0.3],
    [1.5, 0.4],
    [0.5, 0.3],
    [2, 0.2],
  ] as const)
    for (const kind of ['in', 'out', 'inOut'] as const)
      expect(
        distance(
          elastic(a, p, kind),
          gsap.parseEase(`elastic.${kind}(${a}, ${p})`),
          true
        )
      ).toBeLessThanOrEqual(1e-15);
  for (const kind of ['in', 'out', 'inOut'] as const)
    expect(
      distance(
        elastic(1, undefined, kind),
        gsap.parseEase(`elastic.${kind}`),
        true
      )
    ).toBeLessThanOrEqual(1e-15);
});

const LINEAR_ERROR = 0.005;

test.each(Object.keys(cssLinearEase) as CssLinearEaseName[])(
  "easeFromCss(cssLinearEase['%s']) is within cssLinear's error of GSAP's ease",
  (name) => {
    expect(
      distance(easeFromCss(cssLinearEase[name]), gsap.parseEase(name))
    ).toBeLessThanOrEqual(LINEAR_ERROR);
  }
);

test("easeFromCss(cssLinear(e)) is within cssLinear's error of e, for tempo's eases and a spring", () => {
  const all: [string, (p: number) => number][] = [
    ...Object.entries(eases),
    ['spring', spring({ stiffness: 180, damping: 12 })],
    ['back(2.5, inOut)', back(2.5, 'inOut')],
    ['elastic(1.2, 0.4)', elastic(1.2, 0.4)],
  ];
  for (const [name, e] of all) {
    const d = distance(easeFromCss(cssLinear(e)), e);
    expect(d, name).toBeLessThanOrEqual(LINEAR_ERROR);
  }
});
