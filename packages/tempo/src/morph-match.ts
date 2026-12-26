import {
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
  type Cubic,
} from './path-geometry.ts';

/**
 * Match (§5.12, step 6b): pairs the points of two closed outlines that look
 * alike, so that a morph moves each part of a shape to the part of the other
 * that resembles it. Its result is a row: every joint of both outlines, as
 * positions on both. The pair is then cut at the row's positions on both
 * sides, so every joint of both ends stays exact.
 *
 * Everything that decides here uses only `+ − × ÷`, comparisons, `floor` and
 * `Math.sqrt`, in the orders given, so the row is the same on every engine.
 * Reordering a sum changes rows; the golden plans in the tests would show it.
 *
 * Words used throughout: a *joint* is a segment's start point, and joint `i`
 * starts segment `i`; a *position* `i + t` is the point at parameter `t` of
 * segment `i`, so an integer is a joint; a *place* is a fraction of the
 * outline's length from joint 0.
 */

// --- Cubics ------------------------------------------------------------------

/** A cubic: `x0 y0 x1 y1 x2 y2 x3 y3`. */
export type Seg = readonly number[];

/** A pair's correspondence, as `[from position, to position]` in order. */
export type Row = [number, number][];

/** de Casteljau's split of `s` at `t`: the left and the right piece. */
export function splitAt(s: Seg, t: number): [Seg, Seg] {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = s as Cubic;
  const u = 1 - t;
  const ax = u * x0 + t * x1;
  const ay = u * y0 + t * y1;
  const bx = u * x1 + t * x2;
  const by = u * y1 + t * y2;
  const cx = u * x2 + t * x3;
  const cy = u * y2 + t * y3;
  const dx = u * ax + t * bx;
  const dy = u * ay + t * by;
  const ex = u * bx + t * cx;
  const ey = u * by + t * cy;
  const fx = u * dx + t * ex;
  const fy = u * dy + t * ey;
  return [
    [x0, y0, ax, ay, dx, dy, fx, fy],
    [fx, fy, ex, ey, cx, cy, x3, y3],
  ];
}

export const revCubic = (s: Seg): Seg => [
  s[6]!,
  s[7]!,
  s[4]!,
  s[5]!,
  s[2]!,
  s[3]!,
  s[0]!,
  s[1]!,
];

/** A subpath run the other way. */
export const reversed = (segs: readonly Seg[]): Seg[] =>
  segs.map((_, i) => revCubic(segs[segs.length - 1 - i]!));

interface Piece {
  readonly t0: number;
  readonly t1: number;
  readonly L: number;
  /** The length before this piece. */
  readonly at: number;
}

export interface Measured {
  readonly pieces: readonly Piece[];
  readonly total: number;
}

/**
 * A segment measured as §5.12 measures it: §5.12's lengths over its pieces
 * between cusps, none on a cubic that stops without reversing, zero-length
 * pieces left out.
 */
export function measure(s: Seg): Measured {
  const c = s as Cubic;
  const h = hodograph(c);
  const pieces: Piece[] = [];
  let total = 0;
  for (const { t0, t1, L } of cuspPieces(c, h, stopOf(h) !== null)) {
    pieces.push({ t0, t1, L, at: total });
    total += L;
  }
  return { pieces, total };
}

/** The parameter at length `want`: §5.12's inversion on the last piece starting at or before it. */
export function paramAt(s: Seg, m: Measured, want: number): number {
  let p = m.pieces[0]!;
  for (const q of m.pieces) if (q.at <= want) p = q;
  return paramAtLength(s as Cubic, p.L, want - p.at, p.t0, p.t1);
}

// --- The rules and constants --------------------------------------------------

/** Rule T: `|a − b| ≤ 1e-9 · max(|a|, |b|)`. */
export const tie = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** Rule P: places within 1e-9 of a turn are one place. */
const PLACE = 1e-9;
/** Rule U: within 1e-12 in the outline's box, scaled to [−1, 1]. */
const UNIT = 1e-12;
/** Rule A: two directions are in line when the sine between them is within 1e-9. */
const ANGLE = 1e-9;
/** Rule C: costs within 1e-9 a sample are equal. */
const COST = 1e-9;
/** Rule R: the nearest joint is clear at 7/8 of the next one's distance or less. */
const CLEAR = 7 / 8;
/** Rule S: a box whose shorter side is at most 1e-9 of the longer has no shape to match. */
const SIDE = 1e-9;

/** A joint is a corner when the cosine of its turn is at most this: about 26°. */
const CORNER = 0.9;
/** The windows corners are paired in, as fractions of a turn, tried in order. */
const WINDOWS = [1 / 8, 1 / 16, 1 / 32];
/** What pairing the corners may add to the offset's misfit: a turn of about 7° on a round shape. */
const GUARD = 1 / 64;
/** The same when every corner of both sides is in a pair. */
const GUARD_ALL = 1 / 20;
/** The window in which joints of two authored outlines nearly meet. */
const MEET = 1 / 256;
/** The windows joints are paired in when an end is a held value. */
const SNAPS = [1 / 32, 1 / 16, 1 / 8, 1 / 4];
/** Up to this window a pair of joints must be clear. */
const CLEAR_TO = 1 / 16;
/** A row from a held value may always have this many entries. */
const HELD_ROW = 64;
/** The weight of a turn in the offset's cost. */
const TURN = 3;
/** The eighths a segment's lengths are tabled at. */
const KNOTS = 8;

// --- 1 and 2: measure and sample ----------------------------------------------

/** A joint where a direction can be read: its number, its place, and a corner's sense (0 on others). */
interface Joint {
  readonly i: number;
  readonly u: number;
  readonly s: number;
}

interface Outline {
  /** Its segments. */
  readonly n: number;
  /** Its samples. */
  readonly N: number;
  /** Its length, scaled. */
  readonly L: number;
  /** The place of each joint, and 1. */
  readonly u: Float64Array;
  /** The place of the top, where the samples start. */
  readonly top: number;
  /** The joints whose segment before is not short, in order from the top. */
  readonly leads: readonly Joint[];
  /** The leads that are corners, in order. */
  readonly corners: readonly Joint[];
  /** The leads on a straight line: a joint there says nothing about the shape. */
  readonly flat: ReadonlySet<number>;
  /** The samples, the first repeated at the end. */
  readonly X: Float64Array;
  readonly Y: Float64Array;
  /** The parameter on segment `i` at the length `want` from its start. */
  invert(i: number, want: number): number;
}

/** The 16-point rule's nodes and weights on [0, 1], in `gauss`'s order. */
const NODES: number[] = [];
const WEIGHTS: number[] = [];
GL_ABSCISSAE.forEach((x, i) => {
  NODES.push((1 - x) / 2, (1 + x) / 2);
  WEIGHTS.push(GL_WEIGHTS[i]! / 2, GL_WEIGHTS[i]! / 2);
});

function gauss(s: Seg, a: number, b: number): number {
  let q = 0;
  for (let i = 0; i < NODES.length; i++)
    q += WEIGHTS[i]! * speed(s as Cubic, a + (b - a) * NODES[i]!);
  return q * (b - a);
}

/**
 * The tight box, from the joints and the points where a component's
 * derivative is 0, as centre and half sides; and those of y, by segment.
 */
function tightBox(segs: readonly Seg[]): {
  c: [number, number];
  h: [number, number];
  yRoots: number[][];
} {
  const lo: [number, number] = [Infinity, Infinity];
  const hi: [number, number] = [-Infinity, -Infinity];
  const put = (x: number, y: number) => {
    if (x < lo[0]) lo[0] = x;
    if (x > hi[0]) hi[0] = x;
    if (y < lo[1]) lo[1] = y;
    if (y > hi[1]) hi[1] = y;
  };
  const yRoots = segs.map((s) => {
    put(s[0]!, s[1]!);
    put(s[6]!, s[7]!);
    const ts: number[] = [];
    for (const k of [0, 1])
      for (const { t } of legRoots(
        s[k + 2]! - s[k]!,
        s[k + 4]! - s[k + 2]!,
        s[k + 6]! - s[k + 4]!
      )) {
        put(...pointAt(s as Cubic, t));
        if (k === 1) ts.push(t);
      }
    return ts;
  });
  return {
    c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2],
    h: [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2],
    yRoots,
  };
}

/** The unit vector to the first control point away from the start, or (0, 0). */
function direction(s: Seg): [number, number] {
  for (let j = 2; j < 8; j += 2) {
    const x = s[j]! - s[0]!;
    const y = s[j + 1]! - s[1]!;
    const l = Math.sqrt(x * x + y * y);
    if (l > UNIT) return [x / l, y / l];
  }
  return [0, 0];
}

/** Whether both control points lie on the chord's line. */
function isLine(s: Seg): boolean {
  const x = s[6]! - s[0]!;
  const y = s[7]! - s[1]!;
  return (
    Math.abs(x * (s[3]! - s[1]!) - y * (s[2]! - s[0]!)) <= UNIT &&
    Math.abs(x * (s[5]! - s[1]!) - y * (s[4]! - s[0]!)) <= UNIT
  );
}

/**
 * One side measured, scaled to its own box: lengths, places, the top, `N`
 * samples at equal lengths from it, and its leads and corners. Null when it
 * has no shape to match.
 */
function outline(segs: readonly Seg[], N: number): Outline | null {
  const n = segs.length;
  const { c, h, yRoots } = tightBox(segs);
  if (!(Math.min(h[0], h[1]) > SIDE * Math.max(h[0], h[1]))) return null;
  const P: Seg[] = segs.map((s) =>
    s.map((v, j) => (v - c[j & 1]!) / h[j & 1]!)
  );
  const ms = P.map(measure);
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i]! + ms[i]!.total;
  const L = cum[n]!;
  if (!(L > 0) || !Number.isFinite(L)) return null;
  const u = cum.map((v) => v / L);

  // The top: the least y, then the least x. An outline can pass its top more
  // than once; then the one from which it reads least, coordinate by
  // coordinate, so the choice does not depend on where the subpath starts.
  interface Top {
    readonly x: number;
    readonly y: number;
    readonly i: number;
    readonly t: number;
  }
  const tops: Top[] = [];
  for (let i = 0; i < n; i++) {
    tops.push({ x: P[i]![0]!, y: P[i]![1]!, i, t: 0 });
    for (const t of yRoots[i]!) {
      const [x, y] = pointAt(P[i]! as Cubic, t);
      tops.push({ x, y, i, t });
    }
  }
  let minY = Infinity;
  for (const q of tops) if (q.y < minY) minY = q.y;
  let minX = Infinity;
  for (const q of tops) if (q.y - minY <= UNIT && q.x < minX) minX = q.x;
  const reads = (a: Top, b: Top): number => {
    for (let k = 0; k < n; k++) {
      const p = P[(a.i + k) % n]!;
      const q = P[(b.i + k) % n]!;
      for (let j = 0; j < 8; j++) if (p[j] !== q[j]) return p[j]! - q[j]!;
    }
    return a.t - b.t;
  };
  let first: Top | null = null;
  for (const q of tops)
    if (
      q.y - minY <= UNIT &&
      q.x - minX <= UNIT &&
      (first === null || reads(q, first) < 0)
    )
      first = q;
  const f = first!;
  const lengthTo = (i: number, t: number): number => {
    let a = 0;
    for (const p of ms[i]!.pieces)
      if (p.t1 <= t) a = p.at + p.L;
      else if (p.t0 < t) a = p.at + segmentLength(P[i]! as Cubic, p.t0, t);
    return a;
  };
  const top = (cum[f.i]! + (f.t ? lengthTo(f.i, f.t) : 0)) / L;

  // The samples. The parameter at a length is read from a table of each
  // segment's lengths at eighths, by a monotone cubic between them: an
  // inversion for each sample would be most of a pairing's cost.
  const tables: ([Float64Array, Float64Array] | null)[] = P.map(() => null);
  const table = (i: number): [Float64Array, Float64Array] => {
    const S = new Float64Array(KNOTS + 1);
    const V = new Float64Array(KNOTS + 1);
    const s = P[i]!;
    for (let j = 0; j <= KNOTS; j++) {
      V[j] = speed(s as Cubic, j / KNOTS);
      if (j < KNOTS) S[j + 1] = S[j]! + gauss(s, j / KNOTS, (j + 1) / KNOTS);
    }
    return [S, V];
  };
  const dt = 1 / KNOTS;
  const X = new Float64Array(N + 1);
  const Y = new Float64Array(N + 1);
  for (let k = 0; k < N; k++) {
    let v = top + k / N;
    if (v >= 1) v -= 1;
    let a = 0;
    let b = n - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (u[m]! <= v) a = m;
      else b = m - 1;
    }
    while (a > 0 && !(ms[a]!.total > 0)) a--;
    while (!(ms[a]!.total > 0)) a++;
    let w = (v * L - cum[a]!) / ms[a]!.total;
    w = w < 0 ? 0 : w > 1 ? 1 : w;
    const [S, V] = (tables[a] ??= table(a));
    const want = w * S[KNOTS]!;
    let j = 0;
    while (j < KNOTS - 1 && S[j + 1]! <= want) j++;
    const d = S[j + 1]! - S[j]!;
    let t = j / KNOTS;
    if (d > 0) {
      const x = (want - S[j]!) / d;
      const m0 = Math.min(d / V[j]!, 3 * dt);
      const m1 = Math.min(d / V[j + 1]!, 3 * dt);
      t =
        j / KNOTS +
        x * (m0 + x * (3 * dt - 2 * m0 - m1 + x * (m0 + m1 - 2 * dt)));
      t = t < 0 ? 0 : t > 1 ? 1 : t;
    }
    [X[k], Y[k]] = pointAt(P[a]! as Cubic, t);
  }
  X[N] = X[0]!;
  Y[N] = Y[0]!;

  // Leads and corners. A short segment has no direction of its own, so in a
  // run of them only the first joint is a lead, and it turns to the first
  // segment after the run.
  const short = ms.map((m) => !(m.total > PLACE * L));
  const leads: Joint[] = [];
  const corners: Joint[] = [];
  const flat = new Set<number>();
  const z = f.t ? f.i + 1 : f.i;
  for (let k = 0; k < n; k++) {
    const i = (z + k) % n;
    if (!short[(i + n - 1) % n]) leads.push({ i, u: u[i]!, s: 0 });
  }
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n;
    if (short[j]) continue;
    let o = i;
    while (short[o]) o = (o + 1) % n;
    const a = direction(revCubic(P[j]!));
    const b = direction(P[o]!);
    const dot = -(a[0] * b[0] + a[1] * b[1]);
    const cross = -(a[0] * b[1] - a[1] * b[0]);
    if (dot <= CORNER)
      corners.push({
        i,
        u: u[i]!,
        s: cross > ANGLE ? 1 : cross < -ANGLE ? -1 : 0,
      });
    else if (Math.abs(cross) <= ANGLE && isLine(P[j]!) && isLine(P[o]!))
      flat.add(i);
  }
  return {
    n,
    N,
    L,
    u,
    top,
    leads,
    corners,
    flat,
    X,
    Y,
    invert(i, want) {
      const m = ms[i]!;
      if (!(m.total > 0)) return 0;
      want = want < 0 ? 0 : want > m.total ? m.total : want;
      const t = paramAt(P[i]!, m, want);
      return t < 0 ? 0 : t > 1 ? 1 : t;
    },
  };
}

// --- 3: the offset ------------------------------------------------------------

/**
 * How far ahead of its own place each point of `a` finds its match on `b`:
 * the turn of `b`'s samples at the least squared distance, with a cost for
 * turning the shape, so an outline that matches badly everywhere is not spun
 * to gain a little.
 */
function offsetOf(a: Outline, b: Outline): number {
  const N = a.N;
  const { X: AX, Y: AY } = a;
  const { X: BX, Y: BY } = b;
  const cost = new Float64Array(N);
  let least = Infinity;
  let size = 0;
  for (let i = 0; i < N; i++)
    size +=
      AX[i]! * AX[i]! + AY[i]! * AY[i]! + BX[i]! * BX[i]! + BY[i]! * BY[i]!;
  for (let k = 0; k < N; k++) {
    let c = 0;
    let w = 0;
    for (let i = 0, j = k; i < N; i++, j = j + 1 === N ? 0 : j + 1) {
      const p = AX[i]!;
      const q = AY[i]!;
      const r = BX[j]!;
      const s = BY[j]!;
      const x = p - r;
      const y = q - s;
      c += x * x + y * y;
      w += p * s - q * r;
    }
    c += (TURN * (w * w)) / (size / 2);
    cost[k] = c;
    if (c < least) least = c;
  }
  let k = 0;
  while (!(cost[k]! - least <= COST * N || tie(cost[k]!, least))) k++;
  // Between samples, by the parabola through the cost and its neighbours.
  const c = cost[k]!;
  const l = cost[(k + N - 1) % N]!;
  const r = cost[(k + 1) % N]!;
  const d = l - c + (r - c);
  let e = 0;
  if (!tie(l, r) && d > 0 && c > COST * N) {
    e = (l - r) / (2 * d);
    e = e < -0.5 ? -0.5 : e > 0.5 ? 0.5 : e;
  }
  return b.top - a.top + (k + e) / N;
}

// --- 5: the nearest joint -----------------------------------------------------

/** The least distance, the next least, and the first index at the least; −1 for none. */
interface Near {
  d0: number;
  d1: number;
  k: number;
}

/** The nearest when it is within the window and, where that is asked, clear; else −1. */
const accept = ({ d0, d1, k }: Near, w: number, clear: boolean): number =>
  d0 <= w + PLACE && (!clear || (d0 <= CLEAR * d1 && !(d1 - d0 <= PLACE)))
    ? k
    : -1;

/** An ascending list of places walked once, its split beside the last place asked for. */
interface Walk {
  readonly v: readonly number[];
  lo: number;
  last: number;
}
const walk = (v: readonly number[]): Walk => ({ v, lo: 0, last: -Infinity });

/**
 * The nearest and next nearest of a walk's items to the place `at`, by the
 * distance `d`. The items ascend, so the distances fall up to the place and
 * rise after it, round a turn (`round`) too: the two least are beside the
 * place, and a walk whose places ascend, but for one return to the start,
 * is linear. `key` is what the first of equals is taken by.
 */
function beside(
  w: Walk,
  at: number,
  d: (i: number) => number,
  round: boolean,
  key: (i: number) => number
): Near {
  const v = w.v;
  const n = v.length;
  let e: Near = { d0: Infinity, d1: Infinity, k: -1 };
  if (n <= 6) {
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
  while (w.lo < n && v[w.lo]! < at) w.lo++;
  const lo = w.lo;
  const item = (i: number): number =>
    round ? ((i % n) + n) % n : i >= 0 && i < n ? i : -1;
  let found = 0;
  for (let o = -3; o < 3; o++) {
    const i = item(lo + o);
    if (i < 0) continue;
    const x = d(i);
    if (x < e.d0) {
      e = { d0: x, d1: e.d0, k: i };
      found = lo + o;
    } else if (x < e.d1) e.d1 = x;
  }
  // Joints at one place can be more than those three a side.
  if (e.d1 === e.d0)
    for (const step of [-1, 1])
      for (let o = found + step, c = 0; c < n; o += step, c++) {
        const i = item(o);
        if (i < 0 || d(i) !== e.d0) break;
        if (key(i) < key(e.k)) e.k = i;
      }
  return e;
}

// --- 6: anchors ---------------------------------------------------------------

/**
 * Two places that correspond, in order over one turn and unrolled past 1;
 * `ia` and `ib` are the joints there, numbered on through the turn, or −1.
 */
interface Anchor {
  readonly a: number;
  readonly b: number;
  readonly ia: number;
  readonly ib: number;
}

const mod1 = (v: number): number => {
  v -= Math.floor(v);
  return v >= 1 ? 0 : v;
};

/**
 * The joints of two outlines that are each other's nearest across the
 * offset, among joints of the same sense, in order of `from`'s; none when
 * `to`'s are then out of order.
 */
function mutual(
  A: Outline,
  B: Outline,
  ca: readonly Joint[],
  cb: readonly Joint[],
  off: number,
  w: number,
  clear: boolean
): Anchor[] {
  const gap = (x: Joint, y: Joint): number =>
    Math.abs(mod1(y.u - x.u - off + 0.5) - 0.5);
  // Both lists go once round the turn; read from joint 0 on, they ascend.
  const turn = (l: readonly Joint[]): number[] => {
    let z = 0;
    for (let i = 1; i < l.length; i++) if (l[i]!.i < l[i - 1]!.i) z = i;
    return l.map((_, i) => (z + i) % l.length);
  };
  const oa = turn(ca);
  const ob = turn(cb);
  const bySense = (l: readonly Joint[], order: readonly number[]) =>
    [-1, 0, 1].map((s) => {
      const at = order.filter((i) => l[i]!.s === s);
      return { at, walk: walk(at.map((i) => l[i]!.u)) };
    });
  const ga = bySense(ca, oa);
  const gb = bySense(cb, ob);
  const nearest = (
    groups: ReturnType<typeof bySense>,
    s: number,
    at: number,
    d: (i: number) => number
  ): number => {
    const g = groups[s + 1]!;
    const e = beside(
      g.walk,
      at,
      (i) => d(g.at[i]!),
      true,
      (i) => g.at[i]!
    );
    if (e.k >= 0) e.k = g.at[e.k]!;
    return accept(e, w, clear);
  };
  const back: number[] = [];
  for (const j of ob) {
    const y = cb[j]!;
    back[j] = nearest(ga, y.s, mod1(y.u - off), (i) => gap(ca[i]!, y));
  }
  const out: Anchor[] = [];
  for (const i of oa) {
    const x = ca[i]!;
    const k = nearest(gb, x.s, mod1(x.u + off), (j) => gap(x, cb[j]!));
    if (k < 0 || back[k] !== i) continue;
    const y = cb[k]!;
    const past = out.length > 0 && y.i < out[0]!.ib;
    out.push({
      a: x.u,
      b: past ? y.u + 1 : y.u,
      ia: x.i,
      ib: past ? y.i + B.n : y.i,
    });
  }
  return out.some((e, i) => i > 0 && e.ib <= out[i - 1]!.ib) ? [] : out;
}

/** The mean squared distance from each side's samples to where the anchors put them on the other. */
function misfit(A: Outline, B: Outline, an: readonly Anchor[]): number {
  const N = A.N;
  const E = [...an, { a: an[0]!.a + 1, b: an[0]!.b + 1 }];
  let c = 0;
  const side = (P: Outline, Q: Outline, p: 'a' | 'b', q: 'a' | 'b') => {
    const start = E[0]![p];
    for (let k = 0; k < N; k++) {
      const v = start + mod1(P.top + k / N - start);
      let e = 0;
      let hi = E.length - 2;
      while (e < hi) {
        const m = (e + hi + 1) >> 1;
        if (E[m]![p] <= v) e = m;
        else hi = m - 1;
      }
      const s = E[e]!;
      const t = E[e + 1]!;
      const l = t[p] - s[p];
      const g = l > 0 ? (v - s[p]) / l : 0;
      const z = s[q] + g * (t[q] - s[q]);
      const w = mod1(z - Q.top) * N;
      const m = Math.floor(w);
      const i = m < N ? m : N - 1;
      const f = w - i;
      const x = P.X[k]! - (Q.X[i]! + f * (Q.X[i + 1]! - Q.X[i]!));
      const y = P.Y[k]! - (Q.Y[i]! + f * (Q.Y[i + 1]! - Q.Y[i]!));
      c += x * x + y * y;
    }
  };
  side(A, B, 'a', 'b');
  side(B, A, 'b', 'a');
  return c / (2 * N);
}

// --- 7 and 8: joints and entries ----------------------------------------------

/** A joint inside a span, by its number and its fraction of the span. */
interface Mark {
  readonly i: number;
  readonly w: number;
}

/**
 * Visits each span between two anchors with the joints of both sides
 * strictly inside it and the span's two shares of a turn.
 */
function spans(
  A: Outline,
  B: Outline,
  an: readonly Anchor[],
  visit: (p: Anchor, xs: Mark[], ys: Mark[], la: number, lb: number) => void
): void {
  const f = an[0]!;
  const E: Anchor[] = [
    ...an,
    {
      a: f.a + 1,
      b: f.b + 1,
      ia: f.ia + A.n,
      ib: f.ib < 0 ? -1 : f.ib + B.n,
    },
  ];
  const place = (O: Outline, i: number): number =>
    O.u[i % O.n]! + Math.floor(i / O.n);
  const marks = (
    O: Outline,
    from: number,
    to: number,
    v0: number,
    l: number
  ): Mark[] => {
    const out: Mark[] = [];
    for (let i = from; i < to; i++) {
      const g = l > 0 ? (place(O, i) - v0) / l : 0;
      out.push({ i, w: g < 0 ? 0 : g > 1 ? 1 : g });
    }
    return out;
  };
  for (let e = 0; e + 1 < E.length; e++) {
    const p = E[e]!;
    const q = E[e + 1]!;
    const la = q.a - p.a;
    const lb = q.b - p.b;
    // With the offset alone `to` has no joint at the anchor: its joints are
    // the n from the first at or after the anchor's place.
    let j0 = p.ib + 1;
    let j1 = q.ib;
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

/** Every joint of both sides as an entry, in order; two at one place, one of each side, are one. */
function entries(A: Outline, B: Outline, an: readonly Anchor[]): Anchor[] {
  const out: Anchor[] = [];
  spans(A, B, an, (p, xs, ys, la, lb) => {
    out.push(p);
    const l = (la + lb) / 2;
    let i = 0;
    let k = 0;
    while (i < xs.length || k < ys.length) {
      const x = xs[i];
      const y = ys[k];
      const both =
        x !== undefined && y !== undefined && Math.abs(x.w - y.w) * l <= PLACE;
      const ofA = x !== undefined && (both || y === undefined || x.w < y.w);
      const ofB = both || !ofA;
      const w = ofA ? x.w : y!.w;
      out.push({
        a: p.a + w * la,
        b: p.b + w * lb,
        ia: ofA ? x.i : -1,
        ib: ofB ? y!.i : -1,
      });
      if (ofA) i++;
      if (ofB) k++;
    }
  });
  return out;
}

/**
 * One pass of pairing joints within the window: round the whole turn when
 * the anchors are the offset alone, else inside each span, adding to them.
 */
function join(
  A: Outline,
  B: Outline,
  an: readonly Anchor[],
  off: number,
  w: number,
  withFlat: boolean
): readonly Anchor[] {
  const clear = w <= CLEAR_TO;
  const take = (O: Outline): readonly Joint[] =>
    withFlat ? O.leads : O.leads.filter((j) => !O.flat.has(j.i));
  if (an[0]!.ib < 0) {
    const c = mutual(A, B, take(A), take(B), off, w, clear);
    return c.length > 0 ? c : an;
  }
  const la = new Set(take(A).map((j) => j.i));
  const lb = new Set(take(B).map((j) => j.i));
  const place = (O: Outline, i: number): number =>
    O.u[i % O.n]! + Math.floor(i / O.n);
  const out: Anchor[] = [];
  spans(A, B, an, (p, allX, allY, da, db) => {
    out.push(p);
    const l = (da + db) / 2;
    const xs = allX.filter((x) => la.has(x.i % A.n));
    const ys = allY.filter((y) => lb.has(y.i % B.n));
    const vx = walk(xs.map((x) => x.w));
    const vy = walk(ys.map((y) => y.w));
    const nearest = (v: Walk, at: number, d: (i: number) => number): number =>
      accept(
        beside(v, at, d, false, (i) => i),
        w,
        clear
      );
    const back = ys.map((y) =>
      nearest(vx, y.w, (i) => Math.abs(xs[i]!.w - y.w) * l)
    );
    xs.forEach((x, i) => {
      const k = nearest(vy, x.w, (j) => Math.abs(x.w - ys[j]!.w) * l);
      if (k < 0 || back[k] !== i) return;
      const y = ys[k]!;
      out.push({ a: place(A, x.i), b: place(B, y.i), ia: x.i, ib: y.i });
    });
  });
  return out;
}

// --- 9: positions and the row -------------------------------------------------

/** One side of the entries as positions. A cut lies on the segment of the joint before it. */
function positions(
  O: Outline,
  es: readonly Anchor[],
  p: 'a' | 'b',
  j: 'ia' | 'ib'
): number[] {
  const m = es.length;
  const out = new Array<number>(m);
  let z = 0;
  while (es[z]![j] < 0) z++;
  let i = es[z]![j];
  // 1 for the entries reached after the end of the list, a turn on.
  let turn = 0;
  let before = 0;
  for (let k = 0; k < m; k++) {
    if (z + k === m) turn = 1;
    const at = (z + k) % m;
    const e = es[at]!;
    if (e[j] >= 0) {
      i = e[j] + turn * O.n;
      before = 0;
      out[at] = e[j] % O.n;
      continue;
    }
    const s = i % O.n;
    let t = O.invert(s, (e[p] + turn - Math.floor(i / O.n) - O.u[s]!) * O.L);
    if (t < before) t = before;
    before = t;
    out[at] = s + t;
  }
  return out;
}

/**
 * The row of a matched pair, both sides as step 4 left them: every joint of
 * both, `from`'s joint 0 first. `held` says that an end is a value captured
 * from a morph, whose joints are snapped to the other side's in wider and
 * wider windows, so a chain of redirects does not add joints without end.
 * Null when there is no shape to match, or a held row stays too long: the
 * pair is aligned instead.
 */
export function matchRow(
  fs: readonly Seg[],
  ts: readonly Seg[],
  held: boolean,
  N: number
): Row | null {
  const A = outline(fs, N);
  const B = outline(ts, N);
  if (!A || !B) return null;
  const off = offsetOf(A, B);
  const lone: readonly Anchor[] = [{ a: 0, b: mod1(off), ia: 0, ib: -1 }];
  let an = lone;
  const base = misfit(A, B, lone);
  for (const w of WINDOWS) {
    const c = mutual(A, B, A.corners, B.corners, off, w, true);
    if (c.length === 0) continue;
    const all = c.length === A.corners.length && c.length === B.corners.length;
    if (misfit(A, B, c) <= base + (all ? GUARD_ALL : GUARD)) {
      an = c;
      break;
    }
  }
  let es: readonly Anchor[];
  if (!held) {
    // Joints at one place first, flat ones too, so a joint of `to` at
    // `from`'s joint 0 is one entry; then the joints that nearly meet.
    if (an === lone) an = join(A, B, an, off, 0, true);
    an = join(A, B, an, off, MEET, false);
    es = entries(A, B, an);
  } else {
    const most = Math.max(A.n, B.n, HELD_ROW);
    es = [];
    for (const w of SNAPS) {
      an = join(A, B, an, off, w, true);
      es = entries(A, B, an);
      if (es.length <= most) break;
    }
    if (es.length > most) return null;
  }
  const m = es.length;
  const pa = positions(A, es, 'a', 'ia');
  const pb = positions(B, es, 'b', 'ib');
  const z = es.findIndex((e) => e.ia >= 0 && e.ia % A.n === 0);
  // `to` is one segment and every position is its joint: the whole turn is
  // the piece after the entry before the joint's.
  if (B.n === 1 && pb.every((v) => v === 0 || v === 1)) {
    const joint = es.findIndex((e) => e.ib >= 0);
    const whole = (joint - z + m + m - 1) % m;
    for (let k = 0; k < m; k++) pb[(z + k) % m] = k > whole ? 1 : 0;
  }
  return es.map((_, k) => [pa[(z + k) % m]!, pb[(z + k) % m]!]);
}

// --- 10: the cut, and a given row's fit ---------------------------------------

/**
 * One side cut at a complete row's positions, in the row's order. Each
 * segment is split from its start on, so a piece's bits do not depend on
 * where the row starts.
 */
export function cutSide(
  segs: readonly Seg[],
  ps: readonly number[],
  closed: boolean
): Seg[] {
  const n = segs.length;
  const m = ps.length;
  const v = ps.map((p) => (closed && p === n ? 0 : p));
  const cuts = segs.map(() => new Set<number>());
  for (const p of v) if (p < n) cuts[Math.floor(p)]!.add(p);
  const pieces = new Map<number, Seg>();
  segs.forEach((s, i) => {
    let rest = s;
    let at = i;
    let t0 = 0;
    for (const p of [...cuts[i]!].sort((a, b) => a - b)) {
      if (p === i) continue;
      const t = p - i;
      const [l, r] = splitAt(rest, (t - t0) / (1 - t0));
      pieces.set(at, l);
      rest = r;
      at = p;
      t0 = t;
    }
    pieces.set(at, rest);
  });
  // A side of one segment can have only its joint: one piece is the turn.
  let whole = -1;
  if (closed && v.every((p) => p === v[0])) {
    whole = m - 1;
    for (let k = m - 2; k >= 0; k--)
      if (ps[k] === 0 && ps[k + 1] === n) whole = k;
  }
  return v.map((p, k) => {
    const next = k < m - 1 ? v[k + 1]! : closed ? v[0]! : n;
    if (p !== next || k === whole) return pieces.get(p)!;
    const s = pieces.get(p);
    const x = s ? s[0]! : segs[n - 1]![6]!;
    const y = s ? s[1]! : segs[n - 1]![7]!;
    return [x, y, x, y, x, y, x, y];
  });
}

/**
 * Why a given row does not fit a pair of `n` and `m` segments, or null.
 * Joint 0 of a closed side can be written as its count too.
 */
export function rowMisfit(
  row: Readonly<Row> | readonly (readonly [number, number])[],
  n: number,
  m: number,
  fromClosed: boolean,
  toClosed: boolean
): string | null {
  if (row.length === 0) return 'it has no entries';
  const sides = [
    { name: 'from', n, closed: fromClosed },
    { name: 'to', n: m, closed: toClosed },
  ] as const;
  for (const [k, e] of row.entries())
    for (const s of [0, 1] as const) {
      const { name, n } = sides[s];
      if (!(e[s] <= n))
        return `entry ${k} is at ${e[s]} on ${name}, which has ${n} segments`;
    }
  const v = ([0, 1] as const).map((s) =>
    row.map((e) => (sides[s].closed && e[s] === sides[s].n ? 0 : e[s]))
  );
  for (const [s, { name, n, closed }] of sides.entries()) {
    const at = v[s]!;
    let falls = 0;
    for (let k = 1; k <= at.length; k++) {
      if (k === at.length && !closed) break;
      if (!(at[k % at.length]! < at[k - 1]!)) continue;
      falls++;
      if (falls > (closed ? 1 : 0))
        return `entry ${k % at.length} goes back on ${name}${closed ? ' a second time' : ', which is open'}`;
    }
    const seen = new Set(at);
    for (let j = 0; j < n; j++)
      if (!seen.has(j)) return `no entry for joint ${j} of ${name}`;
  }
  // Where the written path starts: `from`'s joint 0, or an open side's start.
  if ((!fromClosed || toClosed) && v[0]![0] !== 0)
    return `it must start with 0 on from, not ${row[0]![0]}`;
  if (!toClosed && v[1]![0] !== 0)
    return `it must start with 0 on to, not ${row[0]![1]}`;
  return null;
}

/** @internal For tests: the nearest joint, against its definition. */
export const matchInternals = { accept, beside, walk };
