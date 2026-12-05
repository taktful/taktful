import {
  cubicBezier,
  eases,
  libraryEase,
  type EaseRange,
  steps,
  type EaseFn,
  type StepPosition,
} from './ease.ts';
import { buildError } from './errors.ts';
import { parsePathData } from './shader-path.ts';

/**
 * The `tempo/ease` entry (§5.3.5): eases made from a CSS easing function or
 * from path data. Each returns a pure ease that gives what its curve gives
 * at every progress, the ends included; a track refuses one that does not
 * end at 1 (§5.3.5).
 */

function tag(
  fn: (p: number) => number,
  warpable: boolean,
  range: EaseRange = 'any'
): EaseFn {
  return libraryEase(fn, { warpable }, range);
}

// --- easeFromCss -------------------------------------------------------------

// CSS Syntax 3's number token: digits with an optional fraction that has
// digits after its dot (`1.` is not a number), or a fraction alone.
const NUMBER = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/iy;
const PERCENT = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?%/iy;

// CSS white space: space, tab and the newlines, never a no-break space.
const WS = /[ \t\n\r\f]+/;

const MATH =
  /(?:^|[^a-z0-9_-])(?:calc|min|max|clamp|round|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp|abs|sign|progress)\(/;

/**
 * `text` with its comments taken out, each as a space, as CSS's tokenizer
 * drops them between tokens; an unclosed comment runs to the end.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
}

/** `s` without CSS white space at either end. */
function trimCss(s: string): string {
  return s.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '');
}

/** A CSS number at the start of `s`, the whole of `s`, or null. */
function cssNumber(s: string): number | null {
  NUMBER.lastIndex = 0;
  const m = NUMBER.exec(s);
  if (!m || m[0].length !== s.length) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/** A CSS percentage as a number (`50%` is 0.5), or null. */
function cssPercent(s: string): number | null {
  PERCENT.lastIndex = 0;
  const m = PERCENT.exec(s);
  if (!m || m[0].length !== s.length) return null;
  const n = Number(m[0].slice(0, -1));
  return Number.isFinite(n) ? n / 100 : null;
}

const KEYWORDS: Record<string, () => EaseFn> = {
  linear: () => eases.linear,
  ease: () => cubicBezier(0.25, 0.1, 0.25, 1),
  'ease-in': () => cubicBezier(0.42, 0, 1, 1),
  'ease-out': () => cubicBezier(0, 0, 0.58, 1),
  'ease-in-out': () => cubicBezier(0.42, 0, 0.58, 1),
  'step-start': () => steps(1, 'start'),
  'step-end': () => steps(1, 'end'),
};

const STEP_POSITIONS: Record<string, StepPosition> = {
  'jump-start': 'start',
  'jump-end': 'end',
  'jump-none': 'none',
  'jump-both': 'both',
  start: 'start',
  end: 'end',
};

interface LinearPoint {
  readonly output: number;
  input: number | null;
}

/**
 * CSS Easing 2's linear() (§2.1): missing inputs are filled in (the first
 * 0, the last the larger of 1 and the inputs before it, the rest spread
 * evenly between their neighbours), an input below an earlier one is
 * raised to it, and two percentages make two points.
 */
function linearPoints(args: string[], refuse: () => never): LinearPoint[] {
  if (args.length < 2) refuse();
  const points: LinearPoint[] = [];
  let largest = -Infinity;
  args.forEach((arg, k) => {
    const parts = arg.split(WS).filter(Boolean);
    let output: number | null = null;
    const inputs: number[] = [];
    for (const part of parts) {
      const pc = cssPercent(part);
      if (pc !== null) {
        inputs.push(pc);
        continue;
      }
      const n = cssNumber(part);
      if (n === null || output !== null) refuse();
      output = n;
    }
    // <number> && <percentage>{0,2}: the number once, the percentages
    // before or after it, not on both sides.
    if (output === null || inputs.length > 2) refuse();
    if (inputs.length > 0) {
      const at = parts.findIndex((p) => cssPercent(p) === null);
      if (at !== 0 && at !== parts.length - 1) refuse();
    }
    if (inputs.length > 0) {
      for (const input of inputs) {
        const p = { output: output!, input: Math.max(input, largest) };
        largest = p.input;
        points.push(p);
      }
    } else if (k === 0) {
      points.push({ output: output!, input: 0 });
      largest = 0;
    } else if (k === args.length - 1) {
      points.push({ output: output!, input: Math.max(1, largest) });
    } else {
      points.push({ output: output!, input: null });
    }
  });
  // Runs of missing inputs, spread evenly between the points around them.
  for (let k = 0; k < points.length; k++) {
    if (points[k]!.input !== null) continue;
    const a = k - 1;
    let b = k;
    while (points[b]!.input === null) b++;
    const ia = points[a]!.input!;
    const ib = points[b]!.input!;
    for (let j = k; j < b; j++)
      points[j]!.input = ia + ((ib - ia) * (j - a)) / (b - a);
    k = b;
  }
  return points;
}

/** CSS Easing 2's linear easing output for `p`, extending the outer segments. */
function linearAt(points: readonly LinearPoint[], p: number): number {
  let a = 0;
  for (let k = 0; k < points.length; k++) if (points[k]!.input! <= p) a = k;
  if (a === points.length - 1) a--;
  const A = points[a]!;
  const B = points[a + 1]!;
  if (A.input === B.input) return B.output;
  return (
    A.output + ((p - A.input!) / (B.input! - A.input!)) * (B.output - A.output)
  );
}

/**
 * An ease from a CSS `<easing-function>` (§5.3.5): `linear(…)`,
 * `cubic-bezier(…)`, `steps(…)` and the keywords, without math functions.
 * `cubic-bezier()` and `steps()` give `cubicBezier()` and `steps()`, and so
 * their `warpable`; a `linear()` is `warpable` when its outputs never
 * decrease and it gives 0 at 0 and 1 at 1. It gives what the curve gives at
 * every progress, the ends included, as CSS does.
 */
export function easeFromCss(text: string): EaseFn {
  const refuse = (why = ''): never => {
    throw buildError(
      `easeFromCss: ${JSON.stringify(text)} is not a CSS easing function${why}`
    );
  };
  if (typeof text !== 'string') refuse();
  const s = trimCss(stripComments(text)).replace(/[A-Z]/g, (c) =>
    c.toLowerCase()
  );
  if (Object.hasOwn(KEYWORDS, s)) return KEYWORDS[s]!();
  if (MATH.test(s)) refuse(': math functions such as calc() are not read');
  const m = /^([a-z-]+)\(([^()]*)\)$/.exec(s);
  if (!m) refuse();
  const name = m![1]!;
  const args = m![2]!.split(',').map(trimCss);
  if (args.some((a) => a === '')) refuse();
  switch (name) {
    case 'cubic-bezier': {
      const ns = args.map(cssNumber);
      if (ns.length !== 4 || ns.some((n) => n === null)) refuse();
      const [x1, y1, x2, y2] = ns as number[];
      if (x1! < 0 || x1! > 1 || x2! < 0 || x2! > 1)
        refuse(': x1 and x2 must be in [0, 1]');
      return cubicBezier(x1!, y1!, x2!, y2!);
    }
    case 'steps': {
      if (args.length < 1 || args.length > 2) refuse();
      const n = /^[+]?\d+$/.test(args[0]!) ? Number(args[0]) : NaN;
      const pos =
        args.length === 2
          ? Object.hasOwn(STEP_POSITIONS, args[1]!)
            ? STEP_POSITIONS[args[1]!]!
            : refuse()
          : 'end';
      if (!(n >= 1) || (pos === 'none' && n < 2))
        refuse(
          ': steps needs a whole number of steps, at least 2 with jump-none'
        );
      return steps(n, pos);
    }
    case 'linear': {
      const points = linearPoints(args, refuse);
      const fn = (p: number) => linearAt(points, p);
      const rising = points.every(
        (pt, k) => k === 0 || pt.output >= points[k - 1]!.output
      );
      return tag(fn, rising && fn(0) === 0 && fn(1) === 1);
    }
    default:
      return refuse();
  }
}

// --- customEase --------------------------------------------------------------

/** A cubic segment, as x and y control values. */
interface Cubic {
  readonly x: readonly [number, number, number, number];
  readonly y: readonly [number, number, number, number];
}

const bez = (c: readonly number[], t: number): number => {
  const u = 1 - t;
  return (
    u * u * u * c[0]! +
    3 * u * u * t * c[1]! +
    3 * u * t * t * c[2]! +
    t * t * t * c[3]!
  );
};

const dbez = (c: readonly number[], t: number): number => {
  const u = 1 - t;
  return (
    3 * u * u * (c[1]! - c[0]!) +
    6 * u * t * (c[2]! - c[1]!) +
    3 * t * t * (c[3]! - c[2]!)
  );
};

/**
 * Whether a cubic's x never decreases: `x′(t)/3 = a(1 − t)² + 2b(1 − t)t +
 * ct²`, a quadratic in `t`, is at least 0 at both ends and at its vertex if
 * that lies inside (§5.3.5). The test is on the curve, not the control
 * values.
 */
function xRises([x0, x1, x2, x3]: readonly number[]): boolean {
  const a = x1! - x0!;
  const b = x2! - x1!;
  const c = x3! - x2!;
  if (a < 0 || c < 0) return false;
  const A = a - 2 * b + c;
  if (A <= 0) return true; // concave or linear: its minimum is at an end
  const t = (a - b) / A;
  if (!(t > 0 && t < 1)) return true;
  return (a * c - b * b) / A >= 0;
}

/**
 * The largest `t` in [0, 1] with `x(t) = p` on a cubic whose x never
 * decreases and spans `p`: 1 on a vertical piece; else the one root, by
 * Newton's method kept inside a bisection bracket. Only `+ − × ÷`, so it
 * gives the same doubles on every engine.
 */
function solveX(x: readonly number[], p: number): number {
  if (x[0] === x[3]) return 1;
  if (p >= x[3]!) return 1;
  if (p <= x[0]!) return 0;
  let lo = 0;
  let hi = 1;
  let t = (p - x[0]!) / (x[3]! - x[0]!);
  for (let k = 0; k < 100; k++) {
    const f = bez(x, t) - p;
    if (f === 0) return t;
    if (f < 0) lo = t;
    else hi = t;
    if (hi - lo <= 1e-15) break;
    const d = dbez(x, t);
    let next = d > 0 ? t - f / d : NaN;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    t = next;
  }
  return (lo + hi) / 2;
}

/**
 * Reads path data into cubic segments from absolute points: lines (`L`,
 * `H`, `V`) as cubics with controls at their thirds, quadratics (`Q`, `T`)
 * raised to cubics, `S` and `T` reflecting the control before. One subpath:
 * a second `M`, `Z` or an arc is refused.
 */
function cubicsOf(d: string, refuse: (why: string) => never): Cubic[] {
  const cmds = parsePathData(d);
  if (!cmds) refuse(' is not path data');
  const out: Cubic[] = [];
  let cx = 0;
  let cy = 0;
  // The last cubic's second control and the last quadratic's control, for S and T.
  let lastC: [number, number] | null = null;
  let lastQ: [number, number] | null = null;
  const push = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x: number,
    y: number
  ) => {
    out.push({ x: [cx, x1, x2, x], y: [cy, y1, y2, y] });
    cx = x;
    cy = y;
  };
  const line = (x: number, y: number) =>
    push(
      cx + (x - cx) / 3,
      cy + (y - cy) / 3,
      cx + (2 * (x - cx)) / 3,
      cy + (2 * (y - cy)) / 3,
      x,
      y
    );
  const quad = (qx: number, qy: number, x: number, y: number) => {
    push(
      cx + (2 / 3) * (qx - cx),
      cy + (2 / 3) * (qy - cy),
      x + (2 / 3) * (qx - x),
      y + (2 / 3) * (qy - y),
      x,
      y
    );
    lastQ = [qx, qy];
  };
  cmds!.forEach(({ cmd, args: a, repeat }, k) => {
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    const prevC = lastC;
    const prevQ = lastQ;
    lastC = null;
    lastQ = null;
    switch (cmd.toLowerCase()) {
      case 'm':
        if (k === 0) {
          cx = a[0]!;
          cy = a[1]!;
        } else if (repeat) {
          // Pairs after the first of an M are lines.
          line(ox + a[0]!, oy + a[1]!);
        } else refuse(': one subpath only');
        return;
      case 'l':
        return line(ox + a[0]!, oy + a[1]!);
      case 'h':
        return line(ox + a[0]!, cy);
      case 'v':
        return line(cx, oy + a[0]!);
      case 'c':
        push(
          ox + a[0]!,
          oy + a[1]!,
          ox + a[2]!,
          oy + a[3]!,
          ox + a[4]!,
          oy + a[5]!
        );
        lastC = [ox + a[2]!, oy + a[3]!];
        return;
      case 's': {
        const [rx, ry] = prevC
          ? [2 * cx - prevC[0], 2 * cy - prevC[1]]
          : [cx, cy];
        push(rx, ry, ox + a[0]!, oy + a[1]!, ox + a[2]!, oy + a[3]!);
        lastC = [ox + a[0]!, oy + a[1]!];
        return;
      }
      case 'q':
        return quad(ox + a[0]!, oy + a[1]!, ox + a[2]!, oy + a[3]!);
      case 't': {
        const [qx, qy] = prevQ
          ? [2 * cx - prevQ[0], 2 * cy - prevQ[1]]
          : [cx, cy];
        return quad(qx, qy, ox + a[0]!, oy + a[1]!);
      }
      case 'z':
        return refuse(': a closed path is not an ease');
      default:
        return refuse(': arcs are not allowed; write them as cubics');
    }
  });
  return out;
}

/**
 * An ease from SVG path data (§5.3.5): from (0, 0) to (1, 1), each within
 * 1e-9 and made exact, one subpath of lines, cubics and quadratics, whose
 * x(t) never decreases. A vertical piece (all of a segment's x values
 * equal) is a jump: the ease there is the curve's last point at that x, the
 * largest `t`. `x(t) = p` is solved per segment with Newton's method and bisection,
 * not a table. Progress outside [0, 1] gives the value at the nearer end.
 * It is `warpable` when its y control values never decrease and it gives 0
 * at 0.
 */
export function customEase(path: string): EaseFn {
  const refuse = (why: string): never => {
    throw buildError(`customEase: ${JSON.stringify(path)}${why}`);
  };
  if (typeof path !== 'string') refuse(' is not path data');
  const cubics = cubicsOf(path, refuse);
  if (cubics.length === 0) refuse(' has no segment from (0, 0) to (1, 1)');
  // Within 1e-9 of the ends, and made exact: relative numbers that sum to 1
  // in decimal (0.7 + 0.2 + 0.1) need not in doubles.
  const near = (v: number, to: number) => Math.abs(v - to) <= 1e-9;
  const f = cubics[0]!;
  if (!near(f.x[0], 0) || !near(f.y[0], 0)) refuse(' must start at (0, 0)');
  cubics[0] = {
    x: [0, f.x[1], f.x[2], f.x[3]],
    y: [0, f.y[1], f.y[2], f.y[3]],
  };
  const n = cubics.length - 1;
  const l = cubics[n]!;
  if (!near(l.x[3], 1) || !near(l.y[3], 1)) refuse(' must end at (1, 1)');
  cubics[n] = {
    x: [l.x[0], l.x[1], l.x[2], 1],
    y: [l.y[0], l.y[1], l.y[2], 1],
  };
  cubics.forEach((c, k) => {
    if (!xRises(c.x))
      refuse(`: x decreases in segment ${k + 1}; x(t) must never decrease`);
  });
  const starts = cubics.map((c) => c.x[0]);
  const fn = (q: number): number => {
    const p = q <= 0 ? 0 : q >= 1 ? 1 : q;
    // The last segment that starts at or before p holds p's last point.
    let lo = 0;
    let hi = cubics.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= p) lo = mid;
      else hi = mid - 1;
    }
    const c = cubics[lo]!;
    return bez(c.y, solveX(c.x, p));
  };
  const ys = cubics.flatMap((c, k) => (k === 0 ? [...c.y] : c.y.slice(1)));
  const rising = ys.every((y, k) => k === 0 || y >= ys[k - 1]!);
  return tag(fn, rising && fn(0) === 0, 'bounded');
}
