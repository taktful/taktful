import { describe, expect, test } from 'vitest';
import { parseColor, rgbToOklab, oklabToRgb } from '../src/color.ts';
import { cubicBezier, eases, spring, steps, TempoError } from '../src/index.ts';
import {
  clampNegative,
  compatible,
  formatInCalc,
  formatValue,
  interpolate,
  parseString,
} from '../src/values.ts';

// §5.3.4, §5.3.5 and the interpolation references of §6.16.

describe('named eases', () => {
  test('every named ease is exact at its ends', () => {
    for (const [name, ease] of Object.entries(eases)) {
      expect([name, ease(0), ease(1)]).toEqual([name, 0, 1]);
    }
  });

  test('a few known values', () => {
    expect(eases.inQuad(0.5)).toBe(0.25);
    expect(eases.outCubic(0.5)).toBe(0.875);
    expect(eases.inOutQuad(0.25)).toBe(0.125);
    expect(eases.outBack(0.8)).toBeGreaterThan(1);
    expect(eases.outBounce(1 / 2.75)).toBeCloseTo(1, 12);
  });

  test('warpable eases are the monotonic ones', () => {
    expect(eases.inOutSine.warpable).toBe(true);
    expect(eases.outBack.warpable).toBe(false);
    expect(eases.inBounce.warpable).toBe(false);
  });
});

describe('cubicBezier and steps', () => {
  test("cubicBezier matches CSS 'ease'", () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(ease(0.5)).toBeCloseTo(0.8024033877399112, 6);
    expect(ease.warpable).toBe(true);
    expect(cubicBezier(0.3, -0.2, 0.7, 1.2).warpable).toBe(false);
  });

  test('steps follow CSS jump terms', () => {
    expect(steps(4, 'end')(0.3)).toBe(0.25);
    expect(steps(4, 'start')(0.3)).toBe(0.5);
    expect(steps(3, 'both')(0)).toBe(0.25);
    expect(steps(3, 'none')(0.5)).toBe(0.5);
    expect(steps(4)(1)).toBe(1);
  });
});

/** Integrates m x'' = -k (x - 1) - c x' with RK4. */
function integrate(
  k: number,
  c: number,
  m: number,
  v0: number,
  t: number
): number {
  let x = 0;
  let v = v0;
  const h = 1e-5;
  const acc = (x: number, v: number) => (-k * (x - 1) - c * v) / m;
  for (let s = 0; s < t; s += h) {
    const dt = Math.min(h, t - s);
    const k1x = v;
    const k1v = acc(x, v);
    const k2x = v + (dt / 2) * k1v;
    const k2v = acc(x + (dt / 2) * k1x, v + (dt / 2) * k1v);
    const k3x = v + (dt / 2) * k2v;
    const k3v = acc(x + (dt / 2) * k2x, v + (dt / 2) * k2v);
    const k4x = v + dt * k3v;
    const k4v = acc(x + dt * k3x, v + dt * k3v);
    x += (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    v += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
  }
  return x;
}

describe('spring (§5.3.5)', () => {
  const cases = [
    { stiffness: 100, damping: 10, mass: 1, velocity: 0 },
    { stiffness: 170, damping: 26, mass: 1, velocity: 0 }, // critically damped
    { stiffness: 50, damping: 30, mass: 1, velocity: 2 }, // overdamped
    { stiffness: 300, damping: 8, mass: 2, velocity: -3 },
  ];
  for (const c of cases) {
    test(`matches the spring equation for ${JSON.stringify(c)}`, () => {
      const ease = spring(c);
      const T = ease.springDuration! / 1000;
      for (const p of [0.05, 0.1, 0.25, 0.5, 0.75, 0.9]) {
        expect(ease(p)).toBeCloseTo(
          integrate(c.stiffness, c.damping, c.mass, c.velocity, p * T),
          6
        );
      }
      expect(ease(1)).toBe(1);
      expect(ease(2)).toBe(1);
      // Settled: within 0.001 of 1 at its duration.
      expect(
        Math.abs(integrate(c.stiffness, c.damping, c.mass, c.velocity, T) - 1)
      ).toBeLessThan(0.001);
    });
  }

  test('its duration depends only on its parameters', () => {
    expect(spring({ stiffness: 100 }).springDuration).toBe(
      spring({ stiffness: 100 }).springDuration
    );
    expect(() => spring({ damping: 0 })).toThrow(/damping/);
  });

  const KEYS = 'stiffness, damping, mass, velocity';
  const buildErr = (f: () => unknown, message: RegExp): void => {
    let error: unknown;
    try {
      f();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TempoError);
    expect((error as TempoError).code).toBe('build');
    expect((error as TempoError).message).toMatch(message);
  };

  test.each([
    ['stifness', { stifness: 100 }],
    ['beside a known one', { damping: 10, dampening: 10 }],
    ['an undefined one', { masss: undefined }],
  ])('refuses an unknown option: %s', (_, o) => {
    const key = Object.keys(o).find((k) => k !== 'damping')!;
    buildErr(
      () => spring(o as never),
      new RegExp(`^spring: unknown option "${key}"; it takes ${KEYS}$`)
    );
  });

  test('its options are an object', () => {
    buildErr(
      () => spring(null as never),
      /^spring: options must be an object, got null$/
    );
    buildErr(
      () => spring('stiff' as never),
      /^spring: options must be an object, got "stiff"$/
    );
  });

  test('an inherited, non-enumerable or symbol key is neither read nor checked', () => {
    const d = spring().springDuration;
    for (const key of ['stifness', 'stiffness']) {
      const inherited = Object.create({ [key]: 400 }) as object;
      const hidden = Object.defineProperty({}, key, {
        value: 400,
        enumerable: false,
      });
      for (const o of [inherited, hidden, { [Symbol(key)]: 400 }]) {
        expect(spring(o as never).springDuration, key).toBe(d);
      }
    }
  });

  test('every known option still works', () => {
    const c = { stiffness: 300, damping: 8, mass: 2, velocity: -3 };
    expect(spring(c).springDuration).not.toBe(spring().springDuration);
    expect(
      spring({
        stiffness: undefined,
        damping: undefined,
        mass: undefined,
        velocity: undefined,
      }).springDuration
    ).toBe(spring().springDuration);
  });

  describe('keys checked before any value is read, each value from its own descriptor (§4.3, #1)', () => {
    const throwing = (what: string) => () => {
      throw new Error(`${what} getter ran`);
    };

    test('a getter on an unknown key never runs, nor one on a known key before it', () => {
      const o = {};
      // `damping`'s getter, listed first, does not run before `dampening`
      // is refused.
      Object.defineProperty(o, 'damping', {
        get: throwing('damping'),
        enumerable: true,
      });
      Object.defineProperty(o, 'dampening', {
        get: throwing('dampening'),
        enumerable: true,
      });
      buildErr(
        () => spring(o as never),
        new RegExp(`^spring: unknown option "dampening"; it takes ${KEYS}$`)
      );
    });

    test('values are read in the order stiffness, damping, mass, velocity, whatever the key order', () => {
      // damping's getter is listed first, but stiffness is read first.
      const o = {};
      Object.defineProperty(o, 'damping', {
        get: throwing('damping'),
        enumerable: true,
      });
      Object.defineProperty(o, 'stiffness', {
        get: throwing('stiffness'),
        enumerable: true,
      });
      expect(() => spring(o as never)).toThrow('stiffness getter ran');
      // stiffness's getter sets damping, which is read after it: 20, not 10.
      const p = {
        damping: 10,
        get stiffness() {
          (this as { damping: number }).damping = 20;
          return 100;
        },
      };
      expect(spring(p).springDuration).toBe(924);
      expect(spring({ damping: 20 }).springDuration).toBe(924);
      expect(spring({ damping: 10 }).springDuration).toBe(1411);
      // A key stiffness's getter adds after the keys were read is unset:
      // velocity stays 0 (1411 ms), not 5 (1382 ms) (Opus).
      const q: Record<string, unknown> = {
        get stiffness() {
          q.velocity = 5;
          return 100;
        },
      };
      expect(spring(q as never).springDuration).toBe(1411);
      expect(spring({ velocity: 5 }).springDuration).toBe(1382);
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      // Object.keys asks for each descriptor first, the copy second; the
      // second answer deletes the key as it is given.
      let asked = 0;
      const o = new Proxy(
        { stiffness: 300 },
        {
          getOwnPropertyDescriptor: (t, k) => {
            const desc = Reflect.getOwnPropertyDescriptor(t, k);
            if (k === 'stiffness' && ++asked === 2) {
              Reflect.deleteProperty(t, k);
            }
            return desc;
          },
        }
      );
      Object.defineProperty(Object.prototype, 'stiffness', {
        get: throwing('inherited stiffness'),
        configurable: true,
      });
      try {
        expect(spring(o).springDuration).toBe(
          spring({ stiffness: 300 }).springDuration
        );
      } finally {
        Reflect.deleteProperty(Object.prototype, 'stiffness');
      }
    });

    test('a known getter runs once', () => {
      let reads = 0;
      const o = {
        get stiffness() {
          reads++;
          return 300;
        },
      };
      expect(spring(o).springDuration).toBe(
        spring({ stiffness: 300 }).springDuration
      );
      expect(reads).toBe(1);
    });
  });
});

describe('OKLab (§6.16)', () => {
  // Reference values from CSS Color 4.
  test.each([
    ['#ff0000', 0.627955, 0.224863, 0.125846],
    ['#00ff00', 0.86644, -0.233888, 0.179498],
    ['#0000ff', 0.452014, -0.032457, -0.311528],
    ['#ffffff', 1, 0, 0],
    ['#000000', 0, 0, 0],
  ])('%s', (hex, L, a, b) => {
    const ok = rgbToOklab(parseColor(hex)!);
    expect(ok.L).toBeCloseTo(L, 4);
    expect(ok.a).toBeCloseTo(a, 4);
    expect(ok.b).toBeCloseTo(b, 4);
    const back = oklabToRgb(ok);
    const orig = parseColor(hex)!;
    expect(back.r).toBeCloseTo(orig.r, 5);
    expect(back.g).toBeCloseTo(orig.g, 5);
    expect(back.b).toBeCloseTo(orig.b, 5);
  });

  test('the midpoint of red and blue', () => {
    const mid = interpolate(parseString('red'), parseString('blue'), 0.5);
    const r = rgbToOklab(parseColor('red')!);
    const b = rgbToOklab(parseColor('blue')!);
    const want = `oklab(${f((r.L + b.L) / 2)} ${f((r.a + b.a) / 2)} ${f((r.b + b.b) / 2)})`;
    expect(formatValue(mid)).toBe(want);
  });

  test('out-of-range channels are clamped as CSS parses them', () => {
    for (const [wide, inRange] of [
      ['rgb(510 0 0)', 'rgb(255 0 0)'],
      ['rgb(-20 300 128)', 'rgb(0 255 128)'],
      ['rgb(150% 0% 0%)', 'rgb(100% 0% 0%)'],
      ['hsl(0 150% 50%)', 'hsl(0 100% 50%)'],
      ['hsl(0 100% 120%)', 'hsl(0 100% 100%)'],
      ['oklab(1.5 0.1 0.1)', 'oklab(1 0.1 0.1)'],
      ['oklch(0.5 -0.1 30)', 'oklch(0.5 0 30)'],
    ]) {
      expect(parseColor(wide!)).toEqual(parseColor(inRange!));
      expect(
        formatValue(interpolate(parseString(wide!), parseString('black'), 0.5))
      ).toBe(
        formatValue(
          interpolate(parseString(inRange!), parseString('black'), 0.5)
        )
      );
    }
  });

  test('eased progress is clamped for colours and extrapolates numbers', () => {
    expect(
      formatValue(interpolate(parseString('red'), parseString('blue'), 1.3))
    ).toBe('blue');
    expect(
      formatValue(interpolate(parseString('0px'), parseString('100px'), 1.25))
    ).toBe('125px');
  });

  test('lab, lch, hwb and color() convert to sRGB as CSS Color 4 does (round 3, finding 6)', () => {
    const rgb = (c: string) => {
      const v = parseColor(c);
      expect([c, v]).not.toEqual([c, null]);
      return [v!.r, v!.g, v!.b, v!.alpha];
    };
    const near = (c: string, want: number[], digits = 3) => {
      const got = rgb(c);
      want.forEach((w, i) => expect(got[i]).toBeCloseTo(w, digits));
    };
    // sRGB red in CIE Lab (D50) and LCh, from the CSS Color 4 sample code.
    near('lab(54.2917 80.8125 69.8851)', [1, 0, 0, 1]);
    near('lab(54.2917% 64.65% 55.9081%)', [1, 0, 0, 1]);
    near('lch(54.2917 106.8390 40.8526)', [1, 0, 0, 1]);
    near('lab(100 0 0)', [1, 1, 1, 1]);
    near('lab(0 0 0 / 0.5)', [0, 0, 0, 0.5]);
    near('lab(50 none 0)', rgb('lab(50 0 0)'));
    // Lightness is clamped, chroma never negative.
    near('lab(120 0 0)', rgb('lab(100 0 0)'));
    near('lch(50 -10 30)', rgb('lch(50 0 30)'));
    near('hwb(0 0% 0%)', [1, 0, 0, 1]);
    near('hwb(120 20% 30%)', [0.2, 0.7, 0.2, 1]);
    near('hwb(120deg 20 30 / 50%)', [0.2, 0.7, 0.2, 0.5]);
    near('hwb(0 60% 60%)', [0.5, 0.5, 0.5, 1]);
    near('hwb(none 100% 0%)', [1, 1, 1, 1]);
    near('color(srgb 1 0.5 0)', [1, 0.5, 0, 1]);
    near('color(srgb 100% 50% 0% / 0.25)', [1, 0.5, 0, 0.25]);
    near('color(srgb-linear 0.21404 0.21404 1)', [0.5, 0.5, 1, 1]);
    // Out of the sRGB gamut, kept unclamped.
    near('color(display-p3 1 0 0)', [1.0931, -0.2267, -0.1501, 1]);
    near('color(display-p3 1 1 1)', [1, 1, 1, 1]);
    near('color(xyz-d65 0.95047 1 1.08883)', [1, 1, 1, 1]);
    near('color(xyz 0.95047 1 1.08883)', [1, 1, 1, 1]);
    near('color(xyz-d50 0.96422 1 0.82521)', [1, 1, 1, 1]);
    near('color(a98-rgb 1 1 1)', [1, 1, 1, 1]);
    near('color(prophoto-rgb 1 1 1)', [1, 1, 1, 1]);
    near('color(rec2020 1 1 1)', [1, 1, 1, 1]);
    near('color(rec2020 0 0 0)', [0, 0, 0, 1]);
    // sRGB red in the wider spaces, from the CSS Color 4 sample code.
    near('color(display-p3 0.91749 0.20029 0.13856)', [1, 0, 0, 1]);
    near('color(rec2020 0.79198 0.23098 0.07376)', [1, 0, 0, 1]);
    near('color(a98-rgb 0.85859 0 0)', [1, 0, 0, 1], 2);
    for (const bad of [
      'lab(50, 20, 0)',
      'color(display-p3 1 0)',
      'color(unknown 1 0 0)',
      'rgb(1, none, 3)',
    ])
      expect([bad, parseColor(bad)]).toEqual([bad, null]);
  });

  test('colour formats parse', () => {
    for (const c of [
      'rgb(10 20 30 / 50%)',
      'rgba(10, 20, 30, 0.5)',
      'hsl(120 50% 50%)',
      'hsl(120deg, 50%, 50%)',
      'oklab(0.5 0.1 -0.1)',
      'oklch(0.6 0.1 30deg)',
      '#abcd',
      'rebeccapurple',
      'transparent',
    ]) {
      expect([c, parseColor(c)]).not.toEqual([c, null]);
    }
  });
});

describe('value types (§5.3.3)', () => {
  test('lengths with different units are compatible, numbers and lengths are not', () => {
    expect(compatible(parseString('10px'), parseString('50%'))).toBe(true);
    expect(compatible(parseString('10'), parseString('50%'))).toBe(false);
    expect(compatible(parseString('0'), parseString('50%'))).toBe(true);
    expect(compatible(parseString('blur(2px)'), parseString('blur(4px)'))).toBe(
      true
    );
    expect(compatible(parseString('blur(2px)'), parseString('none'))).toBe(
      false
    );
  });

  test('a box-shadow with a colour inside interpolates both', () => {
    const v = interpolate(
      parseString('0 0 4px red'),
      parseString('0 0 8px red'),
      0.5
    );
    expect(formatValue(v)).toMatch(/^0 0 6px oklab\(/);
  });

  test('colours and sums written over several lines parse (round 4, finding 4)', () => {
    expect(parseColor('rgb(255\n0 0)')).toEqual({ r: 1, g: 0, b: 0, alpha: 1 });
    expect(parseColor('rgb(255,\n\t0,\r\n0)')).toEqual({
      r: 1,
      g: 0,
      b: 0,
      alpha: 1,
    });
    expect(parseColor('rgb(\n255 0 0\n/\f0.5\n)')).toEqual({
      r: 1,
      g: 0,
      b: 0,
      alpha: 0.5,
    });
    expect(parseColor('lab(50\n20 0)')).toEqual(parseColor('lab(50 20 0)'));
    expect(parseColor('lab(50\n20 0)')!.r).toBeCloseTo(0.592652, 6);
    expect(parseColor('color(display-p3\n1 0 0)')!.g).toBeCloseTo(-0.226742, 6);
    expect(parseColor('color(display-p3\t1 0 0 /\n0.5)')!.alpha).toBe(0.5);
    expect(parseString('calc(10px\n+\t5px)')).toEqual({
      type: 'length',
      terms: { px: 15 },
      text: 'calc(10px\n+\t5px)',
      // The page accepts a calc() end out of range (round 9, finding 3).
      beyond: true,
    });
    const mid = (a: string, b: string) =>
      formatValue(interpolate(parseString(a), parseString(b), 0.5));
    expect(mid('rgb(255\n0 0)', 'blue')).toBe('oklab(0.54 0.0962 -0.0928)');
    expect(mid('lab(50\n20 0)', 'blue')).toBe('oklab(0.5138 0.0138 -0.1561)');
    expect(mid('color(display-p3\n1 0 0)', 'blue')).toBe(
      'oklab(0.5503 0.1148 -0.0833)'
    );
    expect(mid('0 0 4px rgb(255\n0 0)', '0 0 8px blue')).toBe(
      '0 0 6px oklab(0.54 0.0962 -0.0928)'
    );
  });

  test('two numbers written without a separator are written apart', () => {
    // `1-1` is 1 and -1, `.5.5` is .5 and .5: written back, a space keeps
    // them two numbers when the second has no sign (§5.3.3).
    const at = (a: string, b: string, p: number) =>
      interpolate(parseString(a), parseString(b), p);
    expect(formatValue(at('1-1', '1+1', 0.5))).toBe('1 0');
    expect(formatValue(at('1-1', '1+1', 0.75))).toBe('1 0.5');
    // `+1` is read apart from the `1` by its sign, so the number is
    // marked and always written apart: `1 -0.5`, which reads as `1-0.5`
    // does. A space is needed there after a name (`1em-0.5` is unit
    // `em-0`, `a1-0.5` the ident `a1-0`), and the writer does not see
    // what was before the `1`.
    expect(formatValue(at('1-1', '1+1', 0.25))).toBe('1 -0.5');
    expect(formatValue(at('.5.5', '1.5.5', 0.5))).toBe('1 0.5');
    expect(formatValue(at('0.5.5', '1.5.5', 0.5))).toBe('1 0.5');
    // In CSS a sign splits only unitless numbers (`10px-5px` is one
    // dimension), so polygon() glues with zeros alone: -0 is written 0.
    expect(
      formatValue(at('polygon(0-0, 10px 0)', 'polygon(0-0, 20px 0)', 0.5))
    ).toBe('polygon(0 0,15px 0)');
    // An overshoot across 0, and the forms of the write chain (§5.3.4).
    const over = at('0-1', '0+1', 1.5);
    expect(formatValue(over)).toBe('0 2');
    expect(formatInCalc(over)).toBe('0 calc(2)');
    expect(formatValue(clampNegative(parseString('10-5')))).toBe('10 0');
    // A sign or a unit already keeps them apart.
    expect(formatValue(at('10-5', '10-3', 0.5))).toBe('10-4');
    expect(formatInCalc(at('10-5', '10-3', 0.5))).toBe('calc(10)calc(-4)');
  });
});

/** A number as tempo writes it by default: 4 decimals. */
function f(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r === 0 ? 0 : r);
}
