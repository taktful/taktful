// Tested against GSAP's and tempo's eases in packages/gsap-adapter/src/
// (css-ease.test.ts, tempo-eases.test.ts), which has both libraries.

/** The GSAP eases a cubic Bézier can follow, by GSAP's names. */
export type CssEaseName =
  | `${'power1' | 'power2' | 'power3' | 'power4' | 'sine'}.${'in' | 'out' | 'inOut'}`
  | `${'expo' | 'circ'}.${'in' | 'out'}`;

/**
 * GSAP's named eases as CSS `cubic-bezier()` strings, for Web Animations
 * and CSS, which do not know GSAP's names:
 * `card.animate(keyframes, { duration: 500, easing: cssEase['power3.out'] })`.
 *
 * GSAP's `power1` to `power4` are the powers 2 to 5 (tempo's `Quad`,
 * `Cubic`, `Quart`, `Quint`). The control points are fitted to GSAP's own
 * curves, keeping each curve within [0, 1] and never moving backwards. The
 * largest error, as a share of the travel over [0, 1]:
 *
 * | ease               | in, out | inOut   |
 * | ------------------ | ------- | ------- |
 * | `power1`           | exact   | 0.31 %  |
 * | `power2`           | exact   | 0.85 %  |
 * | `power3`           | 0.070 % | 2.0 %   |
 * | `power4`           | 0.17 %  | 3.0 %   |
 * | `sine`             | 0.040 % | 0.026 % |
 * | `expo`             | 0.12 %  | none    |
 * | `circ`             | 0.035 % | none    |
 *
 * (`power1` and `power2` in and out are cubics, so their points are exact,
 * to four decimals.) A cubic Bézier is one curve, so the inOut eases, two
 * curves joined in the middle, come out loosest: `power3.inOut` and
 * `power4.inOut` get going sooner than GSAP's and are less steep through
 * the middle. Not here, since
 * a cubic Bézier cannot follow them: `expo.inOut` and `circ.inOut` (more
 * than 3 % off), `elastic` and `bounce` (several turns), `back` (a cubic
 * overshoots, but not as GSAP's does at the ends), `steps` (CSS has its own
 * `steps()`), and GSAP's plug-in eases. For all but `steps` and the
 * plug-ins, use {@link cssLinearEase} where the renderer has Chromium 113 or
 * later, or animate with tempo or GSAP.
 */
export const cssEase: Readonly<Record<CssEaseName, string>> =
  /* @__PURE__ */ Object.freeze({
    'power1.in': 'cubic-bezier(0.3333, 0, 0.6667, 0.3333)',
    'power1.out': 'cubic-bezier(0.3333, 0.6667, 0.6667, 1)',
    'power1.inOut': 'cubic-bezier(0.484, 0.042, 0.516, 0.958)',
    'power2.in': 'cubic-bezier(0.3333, 0, 0.6667, 0)',
    'power2.out': 'cubic-bezier(0.3333, 1, 0.6667, 1)',
    'power2.inOut': 'cubic-bezier(0.66, 0, 0.34, 1)',
    'power3.in': 'cubic-bezier(0.447, 0.004, 0.734, -0.059)',
    'power3.out': 'cubic-bezier(0.266, 1.059, 0.553, 0.996)',
    'power3.inOut': 'cubic-bezier(0.775, 0, 0.225, 1)',
    'power4.in': 'cubic-bezier(0.532, 0.014, 0.775, -0.11)',
    'power4.out': 'cubic-bezier(0.225, 1.11, 0.468, 0.986)',
    'power4.inOut': 'cubic-bezier(0.843, 0, 0.157, 1)',
    'sine.in': 'cubic-bezier(0.361, 0, 0.673, 0.485)',
    'sine.out': 'cubic-bezier(0.327, 0.515, 0.639, 1)',
    'sine.inOut': 'cubic-bezier(0.364, 0, 0.636, 1)',
    'expo.in': 'cubic-bezier(0.585, 0.012, 0.841, -0.102)',
    'expo.out': 'cubic-bezier(0.159, 1.102, 0.415, 0.988)',
    'circ.in': 'cubic-bezier(0.564, 0.002, 1, 0.458)',
    'circ.out': 'cubic-bezier(0, 0.542, 0.436, 0.998)',
  });

/** The GSAP eases `cssLinearEase` has, by GSAP's names. */
export type CssLinearEaseName =
  | `${'power2' | 'power3' | 'power4' | 'expo' | 'circ'}.inOut`
  | `${'back' | 'elastic' | 'bounce'}.${'in' | 'out' | 'inOut'}`;

/** Options for {@link cssLinear}. */
export interface CssLinearOptions {
  /**
   * The largest error allowed, as a share of the travel: how far the
   * string's curve may be from the ease's at any progress. Default 0.005
   * (0.5 %). Smaller takes more points.
   */
  error?: number;
}

/**
 * Points are placed on a grid of 0.1 % of the progress, or 0.01 % where a
 * step of 0.1 % is too long, and the curve is checked ten times finer.
 */
const GRID = 10_000;
const CHECK = 10;
/** Give up on a chord this many 0.1 % steps after the last that fit. */
const PATIENCE = 20;

/**
 * Any ease as a CSS `linear()` string, for Web Animations and CSS:
 * `cssLinear(gsap.parseEase('elastic.out(1, 0.5)'))`, or one of tempo's
 * eases or springs. The points are on the ease's curve, each joined by a
 * straight line as far as the line stays within `error` of the curve, so
 * they come close where it bends and far apart where it is straight.
 * Progress goes to 0.1 % (0.01 % where the curve is too steep for that),
 * eased progress to three decimals at the default error (one more for an
 * error ten times smaller). The error is checked at every 0.001 % of
 * progress.
 *
 * `linear()` needs Chromium 113 or later. Throws a `RangeError` if the ease
 * gives a number that is not finite, or if a step of 0.01 % is still too
 * far from it (a jump, or a curve close to vertical with a small `error`).
 */
export function cssLinear(
  ease: (progress: number) => number,
  { error = 0.005 }: CssLinearOptions = {}
): string {
  if (!(error > 0 && error < 1)) {
    throw new RangeError(`cssLinear: error must be in (0, 1), not ${error}`);
  }
  // Enough decimals that rounding takes at most a tenth of the error.
  const digits = Math.ceil(-Math.log10(error / 5) - 1e-9);
  const fine = GRID * CHECK;
  const curve = new Float64Array(fine + 1);
  for (let i = 0; i <= fine; i++) {
    const y = ease(i / fine);
    if (!Number.isFinite(y)) {
      throw new RangeError(`cssLinear: the ease gives ${y} at ${i / fine}`);
    }
    curve[i] = y;
  }
  const at = (g: number) => Number(curve[g * CHECK]!.toFixed(digits));
  /** Whether the chord from grid point a to b is within the error. */
  const fits = (a: number, b: number) => {
    const ya = at(a);
    const yb = at(b);
    const n = (b - a) * CHECK;
    for (let j = 1; j < n; j++) {
      if (Math.abs(ya + ((yb - ya) * j) / n - curve[a * CHECK + j]!) > error) {
        return false;
      }
    }
    return true;
  };
  const points = [0];
  for (let a = 0; a < GRID;) {
    let b = -1;
    for (let c = Math.floor(a / 10) * 10 + 10, miss = 0; c <= GRID; c += 10) {
      if (fits(a, c)) {
        b = c;
        miss = 0;
      } else if (b >= 0 && ++miss > PATIENCE) break;
    }
    if (b < 0) {
      for (let c = a + 1; c < a + 10 && fits(a, c); c++) b = c;
    }
    if (b < 0) {
      throw new RangeError(
        `cssLinear: the ease is more than ${error} from a straight line ` +
          `within 0.01 % after ${a / GRID}`
      );
    }
    points.push(b);
    a = b;
  }
  const last = points.length - 1;
  const parts = points.map((g, i) =>
    i === 0 || i === last
      ? `${at(g)}`
      : `${at(g)} ${Number((g / 100).toFixed(2))}%`
  );
  return `linear(${parts.join(', ')})`;
}

/**
 * GSAP's named eases that a cubic Bézier cannot follow, or follows loosely,
 * as CSS `linear()` strings, for Web Animations and CSS:
 * `card.animate(keyframes, { duration: 800, easing: cssLinearEase['elastic.out'] })`.
 *
 * Each is {@link cssLinear} of GSAP's ease with its default parameters
 * (`back` 1.7, `elastic` 1 and 0.3), within 0.5 % of the travel of GSAP's
 * curve at every progress. `linear()` needs Chromium 113 or later; where the
 * renderer has it, these follow GSAP's inOut eases closer than `cssEase`
 * (`power3.inOut` 2 % off there, `power4.inOut` 3 %). For other parameters
 * or a smaller error, call `cssLinear(gsap.parseEase('elastic.out(1, 0.5)'))`.
 *
 * | ease            | points | characters |
 * | --------------- | ------ | ---------- |
 * | `power2.inOut`  | 12     | 136        |
 * | `power3.inOut`  | 14     | 160        |
 * | `power4.inOut`  | 14     | 164        |
 * | `expo.inOut`    | 14     | 161        |
 * | `circ.inOut`    | 20     | 242        |
 * | `back.in`       | 12     | 146        |
 * | `back.out`      | 12     | 134        |
 * | `back.inOut`    | 16     | 191        |
 * | `elastic.in`    | 25     | 315        |
 * | `elastic.out`   | 24     | 284        |
 * | `elastic.inOut` | 21     | 262        |
 * | `bounce.in`     | 22     | 264        |
 * | `bounce.out`    | 22     | 265        |
 * | `bounce.inOut`  | 32     | 387        |
 */
export const cssLinearEase: Readonly<Record<CssLinearEaseName, string>> =
  /* @__PURE__ */ Object.freeze({
    'power2.inOut':
      'linear(0, 0.013 15%, 0.058 24.4%, 0.132 32.1%, 0.237 39%, 0.374 45.4%, 0.648 55.5%, 0.781 62%, 0.882 69.1%, 0.951 76.9%, 0.991 86.7%, 1)',
    'power3.inOut':
      'linear(0, 0.01 19%, 0.048 27.9%, 0.113 34.5%, 0.205 40%, 0.322 44.8%, 0.465 49.1%, 0.629 53.6%, 0.756 58.2%, 0.855 63.3%, 0.93 69.4%, 0.978 77%, 0.999 89.1%, 1)',
    'power4.inOut':
      'linear(0, 0.009 22.6%, 0.044 30.8%, 0.105 36.6%, 0.19 41.2%, 0.295 45%, 0.429 48.5%, 0.621 52.7%, 0.745 56.3%, 0.844 60.4%, 0.92 65.3%, 0.971 71.7%, 0.997 81.6%, 1)',
    'expo.inOut':
      'linear(0, 0.01 24.4%, 0.045 33%, 0.102 38.5%, 0.176 42.4%, 0.269 45.5%, 0.379 48%, 0.626 52.1%, 0.738 54.7%, 0.831 57.9%, 0.905 62%, 0.959 67.6%, 0.991 76.4%, 1)',
    'circ.inOut':
      'linear(0, 0.019 13.8%, 0.075 26.4%, 0.155 36.2%, 0.243 42.9%, 0.324 46.8%, 0.391 48.8%, 0.445 49.7%, 0.468 49.9%, 0.49 49.99%, 0.5 50%, 0.52 50.04%, 0.555 50.3%, 0.609 51.2%, 0.681 53.4%, 0.762 57.4%, 0.849 64.2%, 0.926 73.8%, 0.981 86.3%, 1)',
    'back.in':
      'linear(0, -0.023 13.2%, -0.095 36.3%, -0.096 46.9%, -0.059 56.1%, 0.012 64.1%, 0.119 71.6%, 0.258 78.5%, 0.424 84.8%, 0.616 90.7%, 0.847 96.6%, 1)',
    'back.out':
      'linear(0, 0.248 5.7%, 0.467 11.7%, 0.655 18%, 0.807 24.5%, 0.929 31.4%, 1.02 39%, 1.078 47.4%, 1.1 57.2%, 1.081 69.8%, 1.004 94.7%, 1)',
    'back.inOut':
      'linear(0, -0.026 10.9%, -0.05 21.1%, -0.031 27.8%, 0.02 33.2%, 0.104 38.1%, 0.215 42.5%, 0.358 46.7%, 0.661 53.8%, 0.803 58.1%, 0.917 62.9%, 0.996 68.1%, 1.041 74.1%, 1.048 81.5%, 1 99.5%, 1)',
    'elastic.in':
      'linear(0, -0.001 31.9%, 0.016 43%, -0.016 50.1%, -0.047 56.3%, -0.03 60.1%, 0.029 64.2%, 0.119 69.4%, 0.131 72%, 0.105 74.3%, 0.037 76.6%, -0.082 79.2%, -0.295 83.3%, -0.356 85.1%, -0.373 86.6%, -0.352 88%, -0.296 89.3%, -0.202 90.6%, -0.071 91.9%, 0.105 93.3%, 0.43 95.5%, 0.742 97.6%, 0.902 98.9%, 0.993 99.9%, 1)',
    'elastic.out':
      'linear(0, 0.087 1%, 0.244 2.3%, 0.554 4.4%, 0.881 6.6%, 1.06 8%, 1.193 9.3%, 1.29 10.6%, 1.349 11.9%, 1.373 13.3%, 1.358 14.8%, 1.299 16.6%, 0.991 22.7%, 0.912 25%, 0.875 27.1%, 0.871 29.5%, 0.916 32.9%, 1.017 38.7%, 1.046 42.5%, 1.033 47.4%, 0.986 55.9%, 0.992 64.1%, 1.005 75.2%, 1)',
    'elastic.inOut':
      'linear(0, -0.001 21.6%, 0.024 29.7%, 0.002 33%, -0.113 39.4%, -0.114 41.2%, -0.082 42.7%, -0.017 44.1%, 0.091 45.6%, 0.462 49.5%, 0.591 51.1%, 0.892 54.2%, 1.005 55.7%, 1.075 57.1%, 1.112 58.6%, 1.115 60.4%, 1.066 63.3%, 0.996 67.2%, 0.975 70.5%, 1.005 81.9%, 1)',
    'bounce.in':
      'linear(0, 0.015 5%, 0.004 9.4%, 0.052 14.4%, 0.061 19.6%, 0.031 24.6%, 0.003 27.4%, 0.119 32.3%, 0.201 37.4%, 0.243 42.4%, 0.247 47.6%, 0.209 52.8%, 0.133 57.9%, 0.003 63.7%, 0.254 68.6%, 0.473 73.6%, 0.657 78.7%, 0.802 83.8%, 0.907 88.9%, 0.974 94.1%, 1 99.3%, 1)',
    'bounce.out':
      'linear(0, 0.02 5.2%, 0.083 10.5%, 0.186 15.7%, 0.33 20.9%, 0.515 26.1%, 0.736 31.2%, 0.999 36.4%, 0.881 41.4%, 0.8 46.4%, 0.757 51.5%, 0.753 56.6%, 0.789 61.7%, 0.86 66.6%, 0.97 71.6%, 0.999 72.8%, 0.949 77.9%, 0.938 82.9%, 0.968 88.2%, 0.998 91.2%, 0.985 96.3%, 1)',
    'bounce.inOut':
      'linear(0, 0.005 3.6%, 0.005 4.9%, 0.031 8.6%, 0.016 12.3%, 0.002 13.7%, 0.079 17.2%, 0.119 20.8%, 0.121 24.4%, 0.083 28%, 0.006 31.6%, 0.004 31.9%, 0.178 35.4%, 0.317 39%, 0.417 42.6%, 0.477 46.1%, 0.5 49.7%, 0.517 53.4%, 0.576 57.1%, 0.676 60.8%, 0.818 64.5%, 1 68.2%, 0.922 71.7%, 0.881 75.3%, 0.879 78.9%, 0.916 82.5%, 0.998 86.5%, 0.97 90.1%, 0.98 93.6%, 0.998 95.8%, 0.996 99.4%, 1)',
  });
