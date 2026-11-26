import { morphInternals as I, type MorphOptions } from '../../src/morph.ts';
import type { MorphSlot } from '../../src/model.ts';
import {
  normalisePath,
  segmentLength,
  type Cubic,
} from '../../src/path-geometry.ts';
import { formatPathData, type PathValue } from '../../src/values.ts';

/** Helpers for the morph tests (§5.12): the steps alone, areas, winding numbers. */

type Pairing = ReturnType<typeof I.pair>;
type Checked = ReturnType<typeof I.check>['checked'];

function end(v: string | PathValue, slot: MorphSlot | 'plan') {
  const e = I.readEnd(v, slot);
  if (typeof e === 'string') throw new Error(e);
  return e;
}

/** The check and the pairing of two ends, with the misfit that dropped the pins. */
export function pairOf(
  from: string | PathValue,
  to: string | PathValue,
  options: MorphOptions = {},
  slot: MorphSlot | 'plan' = 'data'
): { pg: Pairing; checked: Checked; dropped: string | null } {
  const { checked, dropped } = I.check(
    end(from, slot),
    end(to, slot),
    I.checkOptions('test', options),
    slot
  );
  return { pg: I.pair(checked), checked, dropped };
}

/** The check alone; throws the misfit's message. */
export function checkOf(
  from: string | PathValue,
  to: string | PathValue,
  options: MorphOptions = {}
): Checked {
  return I.check(
    end(from, 'data'),
    end(to, 'data'),
    I.checkOptions('t', options),
    'data'
  ).checked;
}

/** The written value at eased progress p as path data. */
export function frameAt(pg: Pairing, p: number): string {
  return formatPathData(I.heldAt(pg, p));
}

/** The value a capture at p holds. */
export function heldAt(pg: Pairing, p: number): PathValue {
  return { type: 'path', subpaths: I.heldAt(pg, p), css: null };
}

/** Step 1's subpaths of one path (against a trivial other end). */
export function stepOne(d: string | PathValue) {
  return checkOf(d, 'M0 0 L1 0').F;
}

const cubicArea = (s: readonly number[], ox: number, oy: number): number => {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = s.map((v, i) =>
    i % 2 ? v - oy : v - ox
  ) as unknown as Cubic;
  return (
    (3 *
      ((y3 - y0) * (x1 + x2) -
        (x3 - x0) * (y1 + y2) +
        y1 * (x0 - x2) -
        x1 * (y0 - y2) +
        y3 * (x2 + x0 / 3) -
        x3 * (y2 + y0 / 3))) /
    20
  );
};

/** Each subpath's signed area, as written (absolute frame, closing line added). */
export function signedAreas(d: string): number[] {
  return normalisePath(d)!
    .filter((sp) => sp.segs.length > 0)
    .map((sp) => {
      let a = 0;
      for (const s of sp.segs) a += cubicArea(s, 0, 0);
      const f = sp.segs[0]!;
      const l = sp.segs[sp.segs.length - 1]!;
      return a + (l[6] * f[1] - f[0] * l[7]) / 2;
    });
}

/** Each subpath's length. */
export function lengths(d: string): number[] {
  return normalisePath(d)!.map((sp) =>
    sp.segs.reduce((a, s) => a + segmentLength(s), 0)
  );
}

/** Points along a path's subpaths, 96 per cubic, for winding numbers. */
function polygons(d: string): [number, number][][] {
  return normalisePath(d)!.map((sp) => {
    const P: [number, number][] = [];
    const segs = sp.segs.length
      ? sp.segs
      : [[...sp.start, ...sp.start, ...sp.start, ...sp.start] as Cubic];
    for (const s of segs)
      for (let k = 0; k < 96; k++) {
        const t = k / 96;
        const u = 1 - t;
        P.push([
          u * u * u * s[0] +
            3 * u * u * t * s[2] +
            3 * u * t * t * s[4] +
            t * t * t * s[6],
          u * u * u * s[1] +
            3 * u * u * t * s[3] +
            3 * u * t * t * s[5] +
            t * t * t * s[7],
        ]);
      }
    return P;
  });
}

/** Winding numbers at the centres of an nx × ny grid over a box. */
export function windings(
  d: string,
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  nx: number,
  ny: number
): Int32Array {
  const polys = polygons(d);
  const out = new Int32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const y = y0 + ((j + 0.4871) / ny) * (y1 - y0);
    const cr: [number, number][] = [];
    for (const p of polys)
      for (let i = 0; i < p.length; i++) {
        const a = p[i]!;
        const b = p[(i + 1) % p.length]!;
        if (a[1] <= y !== b[1] <= y)
          cr.push([
            a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]),
            b[1] > a[1] ? 1 : -1,
          ]);
      }
    for (let i = 0; i < nx; i++) {
      const x = x0 + ((i + 0.5137) / nx) * (x1 - x0);
      let w = 0;
      for (const [xx, dir] of cr) if (xx > x) w += dir;
      out[j * nx + i] = w;
    }
  }
  return out;
}

/** Grid points where two paths fill differently under each rule. */
export function regionDiff(
  a: string,
  b: string,
  box: readonly [number, number, number, number],
  n = 100
): { nonzero: number; evenodd: number } {
  const pa = windings(a, box, n, n);
  const pb = windings(b, box, n, n);
  let nonzero = 0;
  let evenodd = 0;
  for (let i = 0; i < pa.length; i++) {
    if ((pa[i] !== 0) !== (pb[i] !== 0)) nonzero++;
    if ((pa[i]! % 2 !== 0) !== (pb[i]! % 2 !== 0)) evenodd++;
  }
  return { nonzero, evenodd };
}

const ORIG = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  atan2: Math.atan2,
};

/**
 * Runs `fn` `n` times with every result of `Math.sin`, `cos`, `tan` and
 * `atan2` moved by −1, 0 or +1 ulp at random, `cos(0)` and `sin(0)` left
 * exact (as ECMAScript fixes them), and returns the results.
 */
export function underUlp<T>(n: number, fn: (i: number) => T, seed = 1): T[] {
  const f = new Float64Array(1);
  const b = new BigInt64Array(f.buffer);
  const out: T[] = [];
  for (let i = 0; i < n; i++) {
    let s = (seed * 7919 + i * 104729) | 0;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const nudge = (k: keyof typeof ORIG) =>
      ((...a: number[]) => {
        const v = (ORIG[k] as (...x: number[]) => number)(...a);
        if ((k === 'sin' || k === 'cos') && a[0] === 0) return v;
        if (!Number.isFinite(v) || v === 0) return v;
        const r = rnd();
        const d = r < 1 / 3 ? -1n : r < 2 / 3 ? 0n : 1n;
        f[0] = v;
        b[0]! += d;
        return f[0];
      }) as never;
    Math.sin = nudge('sin');
    Math.cos = nudge('cos');
    Math.tan = nudge('tan');
    Math.atan2 = nudge('atan2');
    try {
      out.push(fn(i));
    } finally {
      Object.assign(Math, ORIG);
    }
  }
  return out;
}

/** Distinct values, counted. */
export function hist<T>(xs: readonly T[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) {
    const k = typeof x === 'string' ? x : JSON.stringify(x);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

export const sq = (x: number, y: number, s: number, cw = true): string =>
  cw
    ? `M${x} ${y} L${x + s} ${y} L${x + s} ${y + s} L${x} ${y + s} Z`
    : `M${x} ${y} L${x} ${y + s} L${x + s} ${y + s} L${x + s} ${y} Z`;

export const circ = (cx: number, cy: number, r: number, cw = true): string =>
  `M${cx - r} ${cy} A${r} ${r} 0 1 ${cw ? 1 : 0} ${cx + r} ${cy} A${r} ${r} 0 1 ${cw ? 1 : 0} ${cx - r} ${cy} Z`;

/** P-M2b's corpus: nine shapes with holes, rings, nested circles, an eight and a letter. */
export const CORPUS: Readonly<Record<string, string>> = {
  ringCCW: circ(100, 100, 80) + circ(100, 100, 40, false),
  ringCW: circ(100, 100, 80) + circ(100, 100, 40, true),
  solidSquare: sq(20, 20, 160),
  squareHole: sq(20, 20, 160) + sq(70, 70, 60, false),
  squareInnerCW: sq(20, 20, 160) + sq(70, 70, 60, true),
  twoDotsMixed: circ(60, 100, 30) + circ(140, 100, 30, false),
  target3: circ(100, 100, 90) + circ(100, 100, 60, false) + circ(100, 100, 30),
  eight: 'M40 40 L160 160 L160 40 L40 160 Z',
  letterA:
    'M20 180 L90 20 L110 20 L180 180 L150 180 L130 130 L70 130 L50 180 Z M80 105 L120 105 L100 55 Z',
};

/** A seeded generator, Mulberry32. */
export function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The regions fuzz (P-T5): two to five nested or separate shapes, open lines and near-closed relative squares. */
export function regionShape(rnd: () => number): string {
  const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const k = ri(2, 5);
  let d = '';
  for (let i = 0; i < k; i++) {
    const cx = ri(40, 160);
    const cy = ri(40, 160);
    const r = ri(5, 35);
    const cw = rnd() < 0.5;
    const kind = rnd();
    if (kind < 0.35) d += circ(cx, cy, r, cw);
    else if (kind < 0.7) d += sq(cx - r, cy - r, 2 * r, cw);
    else if (kind < 0.85) {
      const n = ri(3, 7);
      const pts = Array.from({ length: n }, (_, j) => {
        const a = ((cw ? 1 : -1) * 2 * Math.PI * j) / n;
        const rr = r * (0.5 + rnd() * 0.5);
        return `${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`;
      });
      d += `M${pts[0]} L${pts.slice(1).join(' L')} Z`;
    } else if (kind < 0.89)
      d += `M${cx - r} ${cy} L${cx + r} ${cy + ri(-r, r)}`;
    else if (kind < 0.93) {
      const x = (cx - r + rnd()).toFixed(2);
      const y = (cy - r + rnd()).toFixed(2);
      const s2 = (2 * r * (0.5 + rnd() / 2)).toFixed(2);
      d += cw
        ? `M${x} ${y} l${s2} 0 l0 ${s2} l-${s2} 0 l0 -${s2}`
        : `M${x} ${y} l0 ${s2} l${s2} 0 l0 -${s2} l-${s2} 0`;
    } else d += `M${cx - r} ${cy - r} L${cx + r} ${cy + r} Z`;
  }
  return d;
}

/** Opus's fuzz (P-S9): one to four circles of arcs, polygons and open lines. */
export function opusShape(R: () => number): string {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const poly = (
    cx: number,
    cy: number,
    r: number,
    k: number,
    cw: boolean,
    open: boolean
  ) => {
    const pts: number[][] = [];
    for (let i = 0; i < k; i++) {
      const a = ((cw ? -1 : 1) * (2 * Math.PI * i)) / k + R();
      pts.push([r2(cx + r * Math.cos(a)), r2(cy + r * Math.sin(a))]);
    }
    return 'M' + pts.map((p) => p.join(' ')).join(' L') + (open ? '' : ' Z');
  };
  const circ4 = (cx: number, cy: number, r: number, cw: boolean) => {
    const s = cw ? 0 : 1;
    return `M${cx + r} ${cy} A${r} ${r} 0 0 ${s} ${cx} ${cy + (cw ? -r : r)} A${r} ${r} 0 0 ${s} ${cx - r} ${cy} A${r} ${r} 0 0 ${s} ${cx} ${cy + (cw ? r : -r)} A${r} ${r} 0 0 ${s} ${cx + r} ${cy} Z`;
  };
  const k = 1 + Math.floor(R() * 4);
  const parts: string[] = [];
  for (let i = 0; i < k; i++) {
    const cx = r2(20 + R() * 160);
    const cy = r2(20 + R() * 160);
    const r = r2(5 + R() * 60);
    const t = R();
    parts.push(
      t < 0.35
        ? circ4(cx, cy, r, R() < 0.5)
        : poly(cx, cy, r, 3 + Math.floor(R() * 6), R() < 0.5, t > 0.85)
    );
  }
  return parts.join(' ');
}
