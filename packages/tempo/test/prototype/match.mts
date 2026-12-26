// @ts-nocheck
// The prototype of the morph's matching (§5.12, steps 3 to 6), written with the
// design and before the code in src/. Its frames and plans are the ones the
// tests expect (README.md), so it is not changed with the code. "Today" is
// the morph before matching, which it builds on (base.mts), and "the note" the
// design's text. Only + − × ÷ and Math.sqrt decide anything here.
import { load } from './base.mts';

const {
  cuspPieces,
  GL_ABSCISSAE,
  GL_WEIGHTS,
  hodograph,
  legRoots,
  paramAtLength,
  pointAt,
  segmentLength,
  speed,
  stopOf,
} = await load('path-geometry.ts');
export const M = (await load('morph.ts')).morphInternals;

export type Seg = readonly number[];
export type Row = [number, number][];
/** The constants of the note. Rules: P place 1e-9 of a turn, U unit 1e-12 of the scaled box, C cost 1e-9 a sample, R 7/8, S the short side of a box. */
export const K = {
  WINDOWS: [1 / 8, 1 / 16, 1 / 32],
  MEET: 1 / 256,
  SNAPS: [1 / 32, 1 / 16, 1 / 8, 1 / 4],
  CLEARTO: 1 / 16,
  HELD: 64,
  CORNER: 0.9,
  GUARD: 1 / 64,
  FULL: 1 / 20,
  CLEAR: 7 / 8,
  REL: 1e-9,
  P: 1e-9,
  U: 1e-12,
  C: 1e-9,
  SIDE: 1e-9,
  TURN: 3,
  KNOTS: 8,
  TIERS: [
    [16, 128],
    [64, 64],
  ] as number[][],
  EXACT: false,
  /** Tests only: join by comparing every joint with every other. */ BRUTE: false,
  /** Tests only: false keeps pairing by area over 1,000 segments. */ COUNTS: true,
};

const tie = (a: number, b: number) =>
  Math.abs(a - b) <= K.REL * Math.max(Math.abs(a), Math.abs(b));
export const revCubic = (s: Seg): Seg => [
  s[6],
  s[7],
  s[4],
  s[5],
  s[2],
  s[3],
  s[0],
  s[1],
];
export const reversed = (segs: readonly Seg[]) =>
  segs.slice().reverse().map(revCubic);
export function splitAt(s: Seg, t: number): [Seg, Seg] {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = s as any;
  const u = 1 - t;
  const ax = u * x0 + t * x1,
    ay = u * y0 + t * y1,
    bx = u * x1 + t * x2,
    by = u * y1 + t * y2,
    cx = u * x2 + t * x3,
    cy = u * y2 + t * y3;
  const dx = u * ax + t * bx,
    dy = u * ay + t * by,
    ex = u * bx + t * cx,
    ey = u * by + t * cy,
    fx = u * dx + t * ex,
    fy = u * dy + t * ey;
  return [
    [x0, y0, ax, ay, dx, dy, fx, fy],
    [fx, fy, ex, ey, cx, cy, x3, y3],
  ];
}

// --- 6b.1 Measure ----------------------------------------------------------------

interface Joint {
  i: number;
  u: number;
  s: number;
}
export interface Outline {
  n: number;
  N: number;
  L: number;
  u: Float64Array;
  top: number;
  /** The joints whose segment before is not short, in order from the top; and those of them that are corners, in order. */
  leads: Joint[];
  corners: Joint[];
  /** Joints on a straight line: a vertex there says nothing about the shape. They pair with joints in held values only. */
  flat: Set<number>;
  X: Float64Array;
  Y: Float64Array;
  /** The parameter on segment `i` at a length `want` from its start, by step 3's inversion. */
  invert(i: number, want: number): number;
}

/** The tight box: joints, and the points at each component's roots in (0, 1). */
function tightBox(segs: readonly Seg[]) {
  const lo = [Infinity, Infinity],
    hi = [-Infinity, -Infinity];
  const put = (p: number[]) => {
    for (const k of [0, 1]) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  };
  const roots: number[][] = [];
  for (const s of segs) {
    put([s[0], s[1]]);
    put([s[6], s[7]]);
    const ry: number[] = [];
    for (const k of [0, 1])
      for (const r of legRoots(
        s[k + 2] - s[k],
        s[k + 4] - s[k + 2],
        s[k + 6] - s[k + 4]
      )) {
        put(pointAt(s as any, r.t));
        if (k) ry.push(r.t);
      }
    roots.push(ry);
  }
  return { lo, hi, roots };
}

const GN: number[] = [],
  GW: number[] = [];
GL_ABSCISSAE.forEach((x, i) => {
  GN.push((1 - x) / 2, (1 + x) / 2);
  GW.push(GL_WEIGHTS[i] / 2, GL_WEIGHTS[i] / 2);
});
const gauss = (s: Seg, a: number, b: number) => {
  let q = 0;
  for (let i = 0; i < 16; i++)
    q += GW[i] * speed(s as any, a + (b - a) * GN[i]);
  return q * (b - a);
};

export function outline(segs: readonly Seg[], N: number): Outline | null {
  const n = segs.length;
  const { lo, hi, roots } = tightBox(segs);
  const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2],
    h = [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2];
  if (!(Math.min(h[0], h[1]) > K.SIDE * Math.max(h[0], h[1]))) return null;
  const P = segs.map((s) => s.map((v, j) => (v - c[j & 1]) / h[j & 1]));
  const ms = P.map((s) => {
    const g = hodograph(s as any);
    let at = 0;
    const ps = cuspPieces(s as any, g, stopOf(g) !== null).map((p) => {
      const q = { ...p, at };
      at += p.L;
      return q;
    });
    return { ps, L: at };
  });
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + ms[i].L;
  const L = cum[n];
  if (!(L > 0) || !Number.isFinite(L)) return null;
  const u = cum.map((v) => v / L);
  const lenTo = (i: number, t: number) => {
    let a = 0;
    for (const p of ms[i].ps)
      if (p.t1 <= t) a = p.at + p.L;
      else if (p.t0 < t) a = p.at + segmentLength(P[i] as any, p.t0, t);
    return a;
  };
  const invert = (i: number, want: number) => {
    const m = ms[i];
    if (!(m.L > 0)) return 0;
    want = want < 0 ? 0 : want > m.L ? m.L : want;
    let p = m.ps[0];
    for (const q of m.ps) if (q.at <= want) p = q;
    const t = paramAtLength(P[i] as any, p.L, want - p.at, p.t0, p.t1);
    return t < 0 ? 0 : t > 1 ? 1 : t;
  };
  // The top: the least y, then the least x; of several there, the one from which the outline reads least, coordinate by coordinate.
  const cand: number[][] = [];
  for (let i = 0; i < n; i++) {
    cand.push([P[i][0], P[i][1], i, 0]);
    for (const t of roots[i]) {
      const q = pointAt(P[i] as any, t);
      cand.push([q[0], q[1], i, t]);
    }
  }
  let my = Infinity;
  for (const q of cand) if (q[1] < my) my = q[1];
  let mx = Infinity;
  for (const q of cand) if (q[1] - my <= K.U && q[0] < mx) mx = q[0];
  const reads = (a: number[], b: number[]) => {
    for (let k = 0; k < n; k++) {
      const l = P[(a[2] + k) % n],
        r = P[(b[2] + k) % n];
      for (let j = 0; j < 8; j++) if (l[j] !== r[j]) return l[j] - r[j];
    }
    return a[3] - b[3];
  };
  let f = null as unknown as number[];
  for (const q of cand)
    if (q[1] - my <= K.U && q[0] - mx <= K.U && (!f || reads(q, f) < 0)) f = q;
  const top = (cum[f[2]] + (f[3] ? lenTo(f[2], f[3]) : 0)) / L;
  // Samples: N + 1 points at equal lengths from the top, the parameter read from a table of each segment's length at eighths.
  const T: (Float64Array[] | null)[] = P.map(() => null),
    M = K.KNOTS,
    dt = 1 / M;
  const table = (i: number) => {
    const S = new Float64Array(M + 1),
      V = new Float64Array(M + 1);
    for (let j = 0; j <= M; j++) {
      V[j] = speed(P[i] as any, j / M);
      if (j < M) S[j + 1] = S[j] + gauss(P[i], j / M, (j + 1) / M);
    }
    return [S, V];
  };
  const X = new Float64Array(N + 1),
    Y = new Float64Array(N + 1);
  for (let k = 0; k < N; k++) {
    let v = top + k / N;
    if (v >= 1) v -= 1;
    let a = 0,
      b = n - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (u[m] <= v) a = m;
      else b = m - 1;
    }
    while (a > 0 && !(ms[a].L > 0)) a--;
    while (!(ms[a].L > 0)) a++;
    let w = (v * L - cum[a]) / ms[a].L,
      t: number;
    w = w < 0 ? 0 : w > 1 ? 1 : w;
    if (K.EXACT) t = invert(a, w * ms[a].L);
    else {
      const [S, V] = (T[a] ??= table(a)),
        want = w * S[M];
      let j = 0;
      while (j < M - 1 && S[j + 1] <= want) j++;
      const ds = S[j + 1] - S[j];
      if (!(ds > 0)) t = j / M;
      else {
        const x = (want - S[j]) / ds,
          m0 = Math.min(ds / V[j], 3 * dt),
          m1 = Math.min(ds / V[j + 1], 3 * dt);
        t =
          j / M +
          x * (m0 + x * (3 * dt - 2 * m0 - m1 + x * (m0 + m1 - 2 * dt)));
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
    }
    const p = pointAt(P[a] as any, t);
    X[k] = p[0];
    Y[k] = p[1];
  }
  X[N] = X[0];
  Y[N] = Y[0];
  // Leads and corners. A segment no longer than 1e-9 of the outline is short: it has no direction of its own.
  const short = ms.map((m) => !(m.L > K.P * L));
  const dir = (s: Seg): number[] => {
    for (let j = 2; j < 8; j += 2) {
      const a = s[j] - s[0],
        b = s[j + 1] - s[1],
        l = Math.sqrt(a * a + b * b);
      if (l > K.U) return [a / l, b / l];
    }
    return [0, 0];
  };
  const line = (s: Seg) => {
    const x = s[6] - s[0],
      y = s[7] - s[1];
    return (
      Math.abs(x * (s[3] - s[1]) - y * (s[2] - s[0])) <= K.U &&
      Math.abs(x * (s[5] - s[1]) - y * (s[4] - s[0])) <= K.U
    );
  };
  const leads: Joint[] = [],
    corners: Joint[] = [],
    flat = new Set<number>(),
    z = f[3] ? f[2] + 1 : f[2];
  for (let k = 0; k < n; k++) {
    const i = (z + k) % n;
    if (!short[(i + n - 1) % n]) leads.push({ i, u: u[i], s: 0 });
  }
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n;
    if (short[j]) continue;
    let o = i;
    while (short[o]) o = (o + 1) % n;
    const a = dir(revCubic(P[j])),
      b = dir(P[o]),
      dot = -(a[0] * b[0] + a[1] * b[1]),
      cr = -(a[0] * b[1] - a[1] * b[0]);
    if (dot <= K.CORNER)
      corners.push({ i, u: u[i], s: cr > K.P ? 1 : cr < -K.P ? -1 : 0 });
    else if (Math.abs(cr) <= K.P && line(P[j]) && line(P[o])) flat.add(i);
  }
  return { n, N, L, u, leads, corners, flat, top, X, Y, invert };
}

// --- 6b.3 Offset -------------------------------------------------------------------

/** The place on `b` of `a`'s top, less `a`'s top: b = a + offset. The cost: squared distance, plus K.TURN · turn² / size. */
export function offsetOf(a: Outline, b: Outline): number {
  const N = a.N,
    cost = new Float64Array(N);
  let m = Infinity,
    size = 0;
  for (let i = 0; i < N; i++)
    size +=
      a.X[i] * a.X[i] + a.Y[i] * a.Y[i] + b.X[i] * b.X[i] + b.Y[i] * b.Y[i];
  for (let k = 0; k < N; k++) {
    let c = 0,
      w = 0;
    for (let i = 0, j = k; i < N; i++, j = j + 1 === N ? 0 : j + 1) {
      const p = a.X[i],
        q = a.Y[i],
        r = b.X[j],
        s = b.Y[j],
        x = p - r,
        y = q - s;
      c += x * x + y * y;
      w += p * s - q * r;
    }
    c += (K.TURN * (w * w)) / (size / 2);
    cost[k] = c;
    if (c < m) m = c;
  }
  let k = 0;
  while (!(cost[k] - m <= K.C * N || tie(cost[k], m))) k++;
  const l = cost[(k + N - 1) % N],
    r = cost[(k + 1) % N],
    d = l - cost[k] + (r - cost[k]);
  let e = 0;
  if (!tie(l, r) && d > 0 && cost[k] > K.C * N) {
    e = (l - r) / (2 * d);
    e = e < -0.5 ? -0.5 : e > 0.5 ? 0.5 : e;
  }
  return b.top - a.top + (k + e) / N;
}

// --- 6b.4–6 Anchors ----------------------------------------------------------------

/** Places paired on the two outlines, unrolled, in order over one turn. `ia`, `ib` are joints (unrolled) or −1. */
interface Anchor {
  a: number;
  b: number;
  ia: number;
  ib: number;
}

const mod1 = (v: number) => {
  v -= Math.floor(v);
  return v >= 1 ? 0 : v;
};
type Near = { d0: number; d1: number; k: number };
/** The nearest is −1 when it is past the window or, where that is asked, not clearly nearer than the next. */
const accept = ({ d0, d1, k }: Near, w: number, clear: boolean) =>
  d0 <= w + K.P && (!clear || (d0 <= K.CLEAR * d1 && !(d1 - d0 <= K.P)))
    ? k
    : -1;
/** The least and next least of all `n` distances, and the first index at the least: the definition. */
function every(n: number, d: (i: number) => number): Near {
  let d0 = Infinity,
    d1 = Infinity,
    k = -1;
  for (let i = 0; i < n; i++) {
    const v = d(i);
    if (v < d0) {
      d1 = d0;
      d0 = v;
      k = i;
    } else if (v < d1) d1 = v;
  }
  return { d0, d1, k };
}
/**
 * The same from a few neighbours. `v` ascends; `at` is the place looked from. On a line the distances fall up to the split and rise after it,
 * round a turn too, so the two least are beside the split, which `w` keeps: one step on for each item passed, back to the start only when `at`
 * falls (once round a turn). `key` is an item's index in the list the first of equals is taken from.
 */
type Walk = { v: readonly number[]; lo: number; last: number };
const walk = (v: readonly number[]): Walk => ({ v, lo: 0, last: -Infinity });
function beside(
  w: Walk,
  at: number,
  d: (i: number) => number,
  round: boolean,
  key: (i: number) => number
): Near {
  const v = w.v,
    n = v.length;
  if (n <= 6) {
    let e: Near = { d0: Infinity, d1: Infinity, k: -1 };
    for (let i = 0; i < n; i++) {
      const x = d(i);
      if (x < e.d0) e = { d0: x, d1: e.d0, k: i };
      else {
        if (x < e.d1) e.d1 = x;
        if (x === e.d0 && key(i) < key(e.k)) e.k = i;
      }
    }
    return e;
  }
  if (at < w.last) w.lo = 0;
  w.last = at;
  while (w.lo < n && v[w.lo] < at) w.lo++;
  const lo = w.lo;
  const wrap = (i: number) =>
    round ? ((i % n) + n) % n : i >= 0 && i < n ? i : -1;
  let e: Near = { d0: Infinity, d1: Infinity, k: -1 },
    from = 0;
  for (let o = -3; o < 3; o++) {
    const i = wrap(lo + o);
    if (i < 0) continue;
    const x = d(i);
    if (x < e.d0) {
      e = { d0: x, d1: e.d0, k: i };
      from = lo + o;
    } else if (x < e.d1) e.d1 = x;
  }
  if (e.d1 === e.d0)
    for (const step of [-1, 1])
      for (let o = from + step, c = 0; c < n; o += step, c++) {
        const i = wrap(o);
        if (i < 0 || d(i) !== e.d0) break;
        if (key(i) < key(e.k)) e.k = i;
      }
  return e;
}

/** The mutually nearest pairs of two cyclic lists across the offset, in order of `from`'s joints. */
function mutual(
  A: Outline,
  B: Outline,
  ca: Joint[],
  cb: Joint[],
  off: number,
  w: number,
  clear: boolean
): Anchor[] {
  const gap = (x: Joint, y: Joint) =>
    x.s === y.s ? Math.abs(mod1(y.u - x.u - off + 0.5) - 0.5) : Infinity;
  // Both lists go once round the turn; read from joint 0 on they are in order of place.
  const turn = (l: Joint[]) => {
      let z = 0;
      for (let i = 1; i < l.length; i++) if (l[i].i < l[i - 1].i) z = i;
      return l.map((_, i) => (z + i) % l.length);
    },
    oa = turn(ca),
    ob = turn(cb);
  const out: Anchor[] = [];
  let near: (y: Joint | null, x: Joint | null) => number;
  if (K.BRUTE)
    near = (y, x) =>
      accept(
        y
          ? every(ca.length, (i) => gap(ca[i], y))
          : every(cb.length, (j) => gap(x!, cb[j])),
        w,
        clear
      );
  else {
    const by = (l: Joint[], o: number[]) =>
        [-1, 0, 1].map((s) => {
          const k = o.filter((i) => l[i].s === s);
          return { k, w: walk(k.map((i) => l[i].u)) };
        }),
      ga = by(ca, oa),
      gb = by(cb, ob);
    near = (y, x) => {
      const g = (y ? ga : gb)[(y ?? x)!.s + 1],
        e = beside(
          g.w,
          mod1(y ? y.u - off : x!.u + off),
          y ? (i) => gap(ca[g.k[i]], y) : (i) => gap(x!, cb[g.k[i]]),
          true,
          (i) => g.k[i]
        );
      return accept({ ...e, k: e.k < 0 ? -1 : g.k[e.k] }, w, clear);
    };
  }
  const back: number[] = [];
  for (const j of ob) back[j] = near(cb[j], null);
  oa.forEach((i) => {
    const x = ca[i],
      k = near(null, x);
    if (k < 0 || back[k] !== i) return;
    const y = cb[k];
    let b = y.u,
      ib = y.i;
    if (out.length && ib < out[0].ib) {
      b += 1;
      ib += B.n;
    }
    out.push({ a: x.u, b, ia: x.i, ib });
  });
  return out.some((e, i) => i > 0 && e.ib <= out[i - 1].ib) ? [] : out;
}

/** The misfit: the mean squared distance from each side's samples to their places on the other side. */
export function misfit(
  A: Outline,
  B: Outline,
  an: { a: number; b: number }[]
): number {
  const N = A.N,
    E = [...an, { a: an[0].a + 1, b: an[0].b + 1 }];
  let c = 0;
  const side = (P: Outline, Q: Outline, p: 'a' | 'b', q: 'a' | 'b') => {
    for (let k = 0; k < N; k++) {
      const v = E[0][p] + mod1(P.top + k / N - E[0][p]);
      let e = 0,
        hi = E.length - 2;
      while (e < hi) {
        const m = (e + hi + 1) >> 1;
        if (E[m][p] <= v) e = m;
        else hi = m - 1;
      }
      const l = E[e + 1][p] - E[e][p],
        g = l > 0 ? (v - E[e][p]) / l : 0,
        z = E[e][q] + g * (E[e + 1][q] - E[e][q]);
      const w = mod1(z - Q.top) * N,
        m = Math.floor(w),
        i = m < N ? m : N - 1,
        f = w - i;
      const x = P.X[k] - (Q.X[i] + f * (Q.X[i + 1] - Q.X[i])),
        y = P.Y[k] - (Q.Y[i] + f * (Q.Y[i + 1] - Q.Y[i]));
      c += x * x + y * y;
    }
  };
  side(A, B, 'a', 'b');
  side(B, A, 'b', 'a');
  return c / (2 * N);
}

// --- 6b.7–9 Joints, entries and the row -----------------------------------------------

export interface Info {
  offset: number;
  window: number;
  anchors: number;
  joined: number;
  snap: number;
}
type Mark = { i: number; w: number };

/** Between each two anchors, the joints of both sides with their fraction of the span, and the mean `l` of the span's two shares of a turn. */
function spans(
  A: Outline,
  B: Outline,
  an: Anchor[],
  visit: (p: Anchor, xs: Mark[], ys: Mark[], la: number, lb: number) => void
): void {
  const f = an[0],
    E: Anchor[] = [
      ...an,
      {
        a: f.a + 1,
        b: f.b + 1,
        ia: f.ia + A.n,
        ib: f.ib < 0 ? -1 : f.ib + B.n,
      },
    ];
  const place = (O: Outline, i: number) => O.u[i % O.n] + Math.floor(i / O.n);
  const marks = (
    O: Outline,
    from: number,
    to: number,
    v0: number,
    l: number
  ) => {
    const out: Mark[] = [];
    for (let i = from; i < to; i++) {
      const g = l > 0 ? (place(O, i) - v0) / l : 0;
      out.push({ i, w: g < 0 ? 0 : g > 1 ? 1 : g });
    }
    return out;
  };
  for (let e = 0; e + 1 < E.length; e++) {
    const p = E[e],
      q = E[e + 1],
      la = q.a - p.a,
      lb = q.b - p.b;
    // With the offset alone `to` has no joint at the anchor: its joints are the n from the first at or after the place.
    let j0 = p.ib + 1,
      j1 = q.ib;
    if (p.ib < 0) {
      j0 = 0;
      while (place(B, j0) < p.b) j0++;
      j1 = j0 + B.n;
    }
    visit(
      p,
      marks(A, p.ia + 1, q.ia, p.a, la),
      marks(B, j0, j1, p.b, lb),
      la,
      lb
    );
  }
}

/** Every joint of both sides as an entry, in order; two joints at one place, one of each side, are one entry. */
function entries(A: Outline, B: Outline, an: Anchor[]): Anchor[] {
  const out: Anchor[] = [];
  spans(A, B, an, (p, xs, ys, la, lb) => {
    out.push(p);
    const l = (la + lb) / 2;
    let i = 0,
      k = 0;
    while (i < xs.length || k < ys.length) {
      const x = xs[i],
        y = ys[k],
        both = x && y && Math.abs(x.w - y.w) * l <= K.P,
        xf = both || !y || (x && x.w < y.w);
      const w = xf ? x.w : y.w;
      out.push({
        a: p.a + w * la,
        b: p.b + w * lb,
        ia: xf ? x.i : -1,
        ib: both || !xf ? y.i : -1,
      });
      if (xf) i++;
      if (both || !xf) k++;
    }
  });
  return out;
}

/** One pass of joining: the mutually nearest joints within `w`, round the whole turn with the offset alone, else inside each span. */
function join(
  A: Outline,
  B: Outline,
  an: Anchor[],
  off: number,
  w: number,
  held: boolean
): Anchor[] {
  const clear = w <= K.CLEARTO,
    take = (O: Outline) =>
      held ? O.leads : O.leads.filter((j) => !O.flat.has(j.i));
  if (an[0].ib < 0) {
    const c = mutual(A, B, take(A), take(B), off, w, clear);
    return c.length ? c : an;
  }
  const la = new Set(take(A).map((j) => j.i)),
    lb = new Set(take(B).map((j) => j.i)),
    out: Anchor[] = [];
  spans(A, B, an, (p, X, Y, da, db) => {
    out.push(p);
    const l = (da + db) / 2,
      xs = X.filter((x) => la.has(x.i % A.n)),
      ys = Y.filter((y) => lb.has(y.i % B.n));
    const vx = walk(xs.map((x) => x.w)),
      vy = walk(ys.map((y) => y.w)),
      near = (v: Walk, at: number, d: (i: number) => number) =>
        accept(
          K.BRUTE ? every(v.v.length, d) : beside(v, at, d, false, (i) => i),
          w,
          clear
        );
    const back = ys.map((y) =>
      near(vx, y.w, (i) => Math.abs(xs[i].w - y.w) * l)
    );
    xs.forEach((x, i) => {
      const k = near(vy, x.w, (j) => Math.abs(x.w - ys[j].w) * l);
      if (k >= 0 && back[k] === i)
        out.push({
          a: A.u[x.i % A.n] + Math.floor(x.i / A.n),
          b: B.u[ys[k].i % B.n] + Math.floor(ys[k].i / B.n),
          ia: x.i,
          ib: ys[k].i,
        });
    });
  });
  return out;
}

/** One side of the entries as positions, segment + t. A cut lies on the segment of the joint before it. */
function positions(
  O: Outline,
  es: Anchor[],
  p: 'a' | 'b',
  j: 'ia' | 'ib'
): number[] {
  const m = es.length,
    out: number[] = new Array(m);
  let z = 0;
  while (es[z][j] < 0) z++;
  let i = es[z][j],
    lap = 0,
    prev = 0;
  for (let k = 0; k < m; k++) {
    const e = es[(z + k) % m];
    if (z + k === m) lap = 1; // past the end of the list the places are one turn on
    if (e[j] >= 0) {
      i = e[j] + lap * O.n;
      prev = 0;
      out[(z + k) % m] = e[j] % O.n;
      continue;
    }
    const s = i % O.n;
    let t = O.invert(s, (e[p] + lap - Math.floor(i / O.n) - O.u[s]) * O.L);
    if (t < prev) t = prev;
    prev = t;
    out[(z + k) % m] = s + t;
  }
  return out;
}

/** The row of a pair: every joint of both sides, `from`'s joint 0 first. `null`: the pair is aligned. */
export function matchRow(
  fs: readonly Seg[],
  ts: readonly Seg[],
  held = false,
  N = 128
): { row: Row; info: Info } | null {
  const A = outline(fs, N),
    B = outline(ts, N);
  if (!A || !B) return null;
  const off = offsetOf(A, B),
    info: Info = { offset: off, window: 0, anchors: 0, joined: 0, snap: 0 };
  const lone: Anchor[] = [{ a: 0, b: mod1(off), ia: 0, ib: -1 }];
  let an = lone;
  const base = misfit(A, B, lone);
  for (const w of K.WINDOWS) {
    const c = mutual(A, B, A.corners, B.corners, off, w, true);
    if (!c.length) continue;
    const all = c.length === A.corners.length && c.length === B.corners.length;
    if (misfit(A, B, c) <= base + (all ? K.FULL : K.GUARD)) {
      an = c;
      info.window = w;
      info.anchors = c.length;
      break;
    }
  }
  let es: Anchor[];
  if (!held) {
    // Joints at one place, flat ones too, so that a joint of `to` at `from`'s joint 0 is one entry; then the joints that nearly meet.
    if (an === lone) an = join(A, B, an, off, 0, true);
    an = join(A, B, an, off, K.MEET, false);
    es = entries(A, B, an);
  } else {
    const most = Math.max(A.n, B.n, K.HELD);
    es = [];
    for (const w of K.SNAPS) {
      an = join(A, B, an, off, w, true);
      info.snap = w;
      es = entries(A, B, an);
      if (es.length <= most) break;
    }
    if (es.length > most) return null;
  }
  info.joined = an[0].ib < 0 ? 0 : an.length - info.anchors;
  const pa = positions(A, es, 'a', 'ia'),
    pb = positions(B, es, 'b', 'ib'),
    z = es.findIndex((e) => e.ia >= 0 && e.ia % A.n === 0),
    m = es.length;
  // One segment whose positions are all its joint: the whole turn follows the entry before the joint.
  const k0 = es.findIndex((e) => e.ib >= 0);
  if (B.n === 1 && pb.every((v) => v === 0 || v === 1)) {
    const whole = (k0 - z + m + m - 1) % m;
    for (let k = 0; k < m; k++) pb[(z + k) % m] = k > whole ? 1 : 0;
  }
  return { row: es.map((_, k) => [pa[(z + k) % m], pb[(z + k) % m]]), info };
}

// --- 6b.10 Cut ------------------------------------------------------------------------

/** One side cut at a complete row's positions, in the row's order. Each segment is split once, from its start. */
export function cutSide(
  segs: readonly Seg[],
  ps: readonly number[],
  closed = true
): Seg[] {
  const n = segs.length,
    m = ps.length,
    v = ps.map((p) => (closed && p === n ? 0 : p)),
    cuts: Set<number>[] = segs.map(() => new Set()),
    piece = new Map<number, Seg>();
  for (const p of v) if (p < n) cuts[Math.floor(p)].add(p);
  segs.forEach((s, i) => {
    let rest = s,
      at = i,
      t0 = 0;
    for (const p of [...cuts[i]].sort((a, b) => a - b)) {
      if (p === i) continue;
      const t = p - i,
        [l, r] = splitAt(rest, (t - t0) / (1 - t0));
      piece.set(at, l);
      rest = r;
      at = p;
      t0 = t;
    }
    piece.set(at, rest);
  });
  let whole = -1;
  if (closed && v.every((p) => p === v[0])) {
    whole = m - 1;
    for (let k = m - 2; k >= 0; k--)
      if (ps[k] === 0 && ps[k + 1] === n) whole = k;
  }
  return v.map((p, k) => {
    const last = k === m - 1,
      q = last ? (closed ? v[0] : n) : v[k + 1];
    if (p !== q || k === whole) return piece.get(p)!;
    const s = piece.get(p),
      x = s ? s[0] : segs[n - 1][6],
      y = s ? s[1] : segs[n - 1][7];
    return [x, y, x, y, x, y, x, y];
  });
}

// --- Today, and the whole of steps 3 to 6 --------------------------------------------

export const CAP = 1000,
  CAP_HELD = 2000;
export type Held = boolean | { from?: boolean; to?: boolean };
/** Which ends are held values. `true`: `from`. */
const ends = (h: Held) =>
  typeof h === 'boolean'
    ? { from: h, to: false }
    : { from: !!h.from, to: !!h.to };
const size = (l: readonly any[]) =>
  l.reduce((s: number, x: any) => s + x.segs.length, 0);
const NO_PINS = {
  order: undefined,
  reverse: undefined,
  host: undefined,
  segments: undefined,
  closed: undefined,
  start: undefined,
  pieces: undefined,
};
/** A refusal, with which limit it was: an end's own, or the written path's. The latter is the only one that a held capture may turn into the discrete switch. */
const over = (limit: 'from' | 'to' | 'written', message: string) =>
  Object.assign(new Error(message), { limit });
/** Today's check with each end's own limit: 1,000 for an authored end, 2,000 for a held one. The written count is capRule's. */
export const check = (
  a: any,
  b: any,
  o: any = {},
  held: Held = false,
  slot = 'plan'
) => checkAll(a, b, o, held, slot).ck;
/** The same with why today's check dropped its pins (`segments`, `closed` or a split unit), or null. */
export const checkAll = (
  a: any,
  b: any,
  o: any = {},
  held: Held = false,
  slot = 'plan'
) => {
  M.setCap(1e9);
  let ck: any, dropped: string | null;
  try {
    const c = M.check(
      M.readEnd(a, slot),
      M.readEnd(b, slot),
      M.checkOptions('m', o),
      slot
    );
    ck = c.checked;
    dropped = c.dropped;
  } finally {
    M.setCap(CAP);
  }
  const h = ends(held);
  for (const [k, l, x] of [
    ['from', ck.F, h.from],
    ['to', ck.T, h.to],
  ] as const)
    if (size(l) > (x ? CAP_HELD : CAP))
      throw over(
        k,
        `${k} has ${size(l)} segments, over the cap of ${x ? '2,000' : '1,000'}`
      );
  return { ck, dropped };
};
/** Today's steps with today's limits. `held`: with 2,000 instead, as today's steps would run on the design's held values. */
export function today(a: any, b: any, o: any = {}, held: Held = false) {
  const ck = check(a, b, o, held),
    h = ends(held),
    n = capRule(ck).min;
  if (n > (h.from || h.to ? CAP_HELD : CAP))
    throw new Error(`today: ${n} segments`);
  return { ck, pg: M.pair(ck) as any };
}

/** From the check alone: may this pair take the new steps? (Its direction is decided later.) */
export const eligible = (f: any, t: any, keep: boolean) =>
  !keep && f.closed && t.closed && f.area !== 0 && t.area !== 0;
/** The samples per outline, from the path's number of eligible pairs; 0: too many, every pair is aligned. */
export const samplesFor = (pairs: number) =>
  K.TIERS.find(([p]) => pairs <= p)?.[1] ?? 0;

/** Counts alone. `min`: every automatic pair aligned. `bound`: every eligible automatic pair matched. A given row counts its length. */
export function capRule(ck: any, rows: (Row | null)[] | null = null) {
  let min = 0,
    bound = 0,
    pairs = 0;
  const taken = new Set(ck.partner.filter((p: any) => p !== null));
  ck.F.forEach((f: any, i: number) => {
    const j = ck.partner[i],
      t = j === null ? null : ck.T[j],
      n = f.segs.length,
      m = t ? t.segs.length : 0,
      r = t && rows?.[i];
    if (r) {
      min += r.length;
      bound += r.length;
      return;
    }
    const el = t !== null && eligible(f, t, ck.keep);
    if (el) pairs++;
    min += Math.max(n, m);
    bound += el ? n + m : Math.max(n, m);
  });
  ck.T.forEach((t: any, j: number) => {
    if (!taken.has(j)) {
      min += t.segs.length;
      bound += t.segs.length;
    }
  });
  const N = samplesFor(pairs),
    clean = bound <= CAP && N > 0;
  return { min, bound, pairs, N, clean, written: clean ? bound : min };
}
/** Indices by segment count, greatest first; equal counts in step 2's order by area. */
const byCount = (l: readonly any[]) => {
  const at: number[] = [];
  (M.rankByArea(l) as number[]).forEach((i, r) => {
    at[i] = r;
  });
  return at
    .map((_, i) => i)
    .sort((i, j) => l[j].segs.length - l[i].segs.length || at[i] - at[j]);
};
/** Both ends' subpaths paired by the rank of their segment counts: the pairing that writes least. */
export function countOrder(F: readonly any[], T: readonly any[]) {
  const f = byCount(F),
    t = byCount(T),
    order: (number | null)[] = F.map(() => null);
  let least = 0;
  for (let r = 0; r < Math.max(f.length, t.length); r++) {
    least += Math.max(F[f[r]]?.segs.length ?? 0, T[t[r]]?.segs.length ?? 0);
    if (r < f.length && r < t.length) order[f[r]] = t[r];
  }
  return { order, least };
}
/** Why a `match` pin does not fit the ends, or null. */
export function matchFit(ck: any, rows: (Row | null)[]): string | null {
  if (rows.length !== ck.F.length)
    return `match has ${rows.length} entries for ${ck.F.length} subpaths of from`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i],
      j = ck.partner[i];
    if (!r) continue;
    if (j === null) return `match[${i}] is on a subpath without a partner`;
    const f = ck.F[i],
      t = ck.T[j],
      w = rowFit(
        r,
        f.segs.length,
        t.segs.length,
        f.closed && !ck.keep,
        t.closed && !ck.keep
      );
    if (w !== 'complete') return `match[${i}]: ${w}`;
  }
  return null;
}
/** The whole check of the design, from counts alone after steps 1 and 2: the pins that hold, the pairing by count, the cap. */
export function decide(
  a: any,
  b: any,
  o: any = {},
  held: Held = false,
  rows: (Row | null)[] | null = null
) {
  const h = ends(held),
    any = h.from || h.to;
  const { host, ...rest } = o;
  let { ck, dropped } = checkAll(a, b, rest, held);
  const free = () => {
    rows = null;
    o = { ...o, ...NO_PINS };
  };
  if (dropped) free(); // Today's check has gone on without its pins; the rows go with them.
  const bad = rows && matchFit(ck, rows);
  if (bad) {
    if (!any) throw new Error(bad);
    dropped = bad;
    free();
    ck = check(a, b, o, held);
  }
  if (host !== undefined && !dropped) ck = check(a, b, o, held); // `host` is checked after the rows, as the note orders it.
  let cap = capRule(ck, rows),
    counted = false;
  if (any && K.COUNTS && cap.min > CAP) {
    const { order, least } = countOrder(ck.F, ck.T);
    if (cap.min > least) {
      if (rows || Object.keys(NO_PINS).some((k) => o[k] !== undefined))
        dropped ??= `the pins would write ${cap.min} segments`;
      free();
      ck = check(a, b, { ...o, order }, held);
      cap = capRule(ck);
      counted = true;
    }
  }
  const limit = any ? CAP_HELD : CAP;
  if (cap.min > limit)
    throw over(
      'written',
      `${rows && capRule(ck).min <= limit ? 'match: ' : ''}the written path would have ${cap.min} segments, over the cap of ${any ? '2,000' : '1,000'}`
    );
  return { ck, cap, rows, dropped, counted };
}
/** Today's cuts of one side as positions on the directed side, starting where its written path starts. */
function todayPositions(
  segs: readonly Seg[],
  pieces: number[] | null,
  rev: boolean,
  k: number
): number[] {
  const n = segs.length;
  let ps: number[] = [];
  segs.forEach((s, i) => {
    const c = pieces ? pieces[i] : 1;
    const g = hodograph(s as any);
    let at = 0;
    const q = cuspPieces(s as any, g, stopOf(g) !== null).map((p) => {
      const r = { ...p, at };
      at += p.L;
      return r;
    });
    let t0 = 0;
    if (!rev) ps.push(i);
    for (let j = 1; j < c; j++) {
      let t = j / c;
      if (at) {
        const want = (j * at) / c;
        let p = q[0];
        for (const z of q) if (z.at <= want) p = z;
        t = paramAtLength(s as any, p.L, want - p.at, p.t0, p.t1);
      }
      if (!(t > t0)) t = t0;
      if (t > 1) t = 1;
      t0 = t;
      ps.push(rev ? n - 1 - i + (1 - t) : i + t);
    }
    if (rev) ps.push(n - 1 - i);
  });
  if (rev) ps.sort((x, y) => x - y);
  return [...ps.slice(k), ...ps.slice(0, k)];
}
/** Steps 3–6 of the design. `held`: the ends that are mid-morph values. `rows`: the `match` pin. */
export function design(
  a: any,
  b: any,
  o: any = {},
  held: Held = false,
  pin: (Row | null)[] | null = null
) {
  const { ck, cap, rows, dropped, counted } = decide(a, b, o, held, pin),
    pg = M.pair(ck) as any,
    h = ends(held);
  const match: (Row | null)[] = ck.F.map(() => null);
  const pairs: any[] = [];
  for (const p of pg.pairs) {
    if (p.lone) {
      pairs.push(p);
      continue;
    }
    const F = ck.F[p.fi],
      T = ck.T[p.ti],
      rf = pg.plan.reverse.from[p.fi],
      rt = pg.plan.reverse.to[p.ti];
    const fs = rf ? reversed(F.segs) : F.segs,
      ts = rt ? reversed(T.segs) : T.segs;
    let row: Row | null = rows?.[p.fi] ?? null,
      info: Info | null = null;
    // Step 4 is done: the pair is matched when the directed areas have the same sign.
    if (
      !row &&
      cap.clean &&
      eligible(F, T, ck.keep) &&
      (F.area < 0 !== rf) === (T.area < 0 !== rt)
    ) {
      const r = matchRow(fs, ts, h.from || h.to, cap.N);
      if (r) {
        row = r.row;
        info = r.info;
      }
    }
    if (!row) {
      // 6a: today's decisions as a row
      const c = pg.plan.pieces[p.fi],
        nf = F.segs.length,
        nt = T.segs.length,
        k = pg.plan.start[p.fi] ?? 0,
        kf = F.closed && !T.closed ? k : 0,
        kt = F.closed && !T.closed ? 0 : k;
      const pa = todayPositions(F.segs, nf < nt ? c : null, rf, kf),
        pb = todayPositions(T.segs, nt < nf ? c : null, rt, kt);
      row = pa.map((x, i) => [x, pb[i]] as [number, number]);
    }
    const f = cutSide(
        fs,
        row.map((r) => r[0]),
        F.closed && !ck.keep
      ),
      t = cutSide(
        ts,
        row.map((r) => r[1]),
        T.closed && !ck.keep
      );
    match[p.fi] = row;
    pairs.push({
      ...p,
      f: { ...p.f, segs: f },
      t: { ...p.t, segs: t },
      row,
      info,
    });
  }
  return {
    ck,
    pg,
    cap,
    match,
    pairs,
    dropped,
    counted,
    count: pairs.reduce((s, p) => s + p.f.segs.length, 0),
  };
}

/** A `match` row against its pair: 'complete', or why it does not fit (the note, "Validation"). */
export function rowFit(
  row: Row,
  n: number,
  m: number,
  cf: boolean,
  ct: boolean
): string {
  const N = [n, m],
    C = [cf, ct];
  if (!row.length) return 'empty';
  for (const e of row)
    for (const s of [0, 1])
      if (!(e[s] >= 0 && e[s] <= N[s])) return 'out of range';
  const v = row.map((e) =>
    [0, 1].map((s) => (C[s] && e[s] === N[s] ? 0 : e[s]))
  );
  for (const s of [0, 1]) {
    let falls = 0;
    for (let k = 1; k < v.length; k++) if (v[k][s] < v[k - 1][s]) falls++;
    if (C[s] && v[0][s] < v[v.length - 1][s]) falls++;
    if (falls > (C[s] ? 1 : 0)) return 'out of order';
    const seen = new Set(v.map((e) => e[s]));
    for (let j = 0; j < N[s]; j++)
      if (!seen.has(j))
        return `no entry for joint ${j} of ${s ? 'to' : 'from'}`;
  }
  if (
    (cf && v[0][0] !== 0 && ct) ||
    (!cf && v[0][0] !== 0) ||
    (!ct && v[0][1] !== 0)
  )
    return 'starts elsewhere';
  return 'complete';
}
