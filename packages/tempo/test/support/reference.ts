import { warpForward, warpInverse } from '../../src/ease.ts';
import type { Channel } from '../../src/channels.ts';
import { decideEnds } from '../../src/bind.ts';
import {
  evalPart,
  keywordStart,
  MORPH_PROGRESS_MAX,
} from '../../src/evaluate.ts';
import {
  BASELINE,
  type BNode,
  type BPart,
  type Captured,
  type Period,
  type Placement,
  type Sampled,
} from '../../src/model.ts';
import type { Core } from '../../src/program.ts';
import {
  addsTo,
  addValue,
  withPrecision,
  type Value,
} from '../../src/values.ts';
import { flattenFallback } from '../../src/writer.ts';

/**
 * The reference evaluator (§5.4.5): §5.2 to §5.4 followed literally, with no
 * caching, no stored captures, no pruning and no early stop. Moments are
 * worked out here from the tree, not taken from the binding. It shares only
 * the bound tree and the value interpolation with the library.
 */

interface RItem {
  part: BPart | null;
  sentinel: boolean;
  replace: boolean;
  /**
   * Fills forwards / backwards, in the direction of the node whose stack
   * holds it: a reverse, or a yoyo's reversed copy, swaps them (§5.2).
   */
  fwd: boolean;
  bwd: boolean;
  /** The value shown needs the part's capture. */
  needs: boolean;
  /**
   * §5.12: a morph past ±1e150 that needs its capture is left out if its
   * check passes, which reads the capture, so it is asked only where the
   * composition reaches the item.
   */
  out?: () => boolean;
  value: () => Sampled;
  /** A folded stack's kind: what its composite adds with. */
  kind?: Value | null;
}

type Ancestor = { node: BNode; index: number };

/** The path from the root to a node: each ancestor and the child index taken. */
function pathTo(root: BNode, target: BNode): Ancestor[] | null {
  if (root === target) return [];
  const kids: BNode[] =
    root.kind === 'seq' || root.kind === 'par'
      ? [...root.children]
      : 'child' in root
        ? [root.child]
        : [];
  for (let i = 0; i < kids.length; i++) {
    const p = pathTo(kids[i]!, target);
    if (p) return [{ node: root, index: i }, ...p];
  }
  return null;
}

/** Maps a time in a child's frame up into its parent's frame. */
function upOne(a: Ancestor, t: number): number {
  const n = a.node;
  switch (n.kind) {
    case 'seq':
      return t + n.offsets[a.index]!;
    case 'at':
      return t + n.offset;
    case 'speed':
      return t / n.f;
    case 'warp':
      return warpInverse(t, n.D, n.ease, n.child.d);
    case 'reverse':
      return n.d - t;
    default:
      return t;
  }
}

/** Placement-local time to a child's local time, down one ancestor. */
function downOne(a: Ancestor, T: number): number {
  const n = a.node;
  switch (n.kind) {
    case 'seq':
      return T - n.offsets[a.index]!;
    case 'at':
      return T - n.offset;
    case 'speed':
      return T * n.f;
    case 'warp':
      return warpForward(T, n.D, n.ease, n.child.d);
    default:
      return T;
  }
}

interface Moment {
  /** The capture moment, placement-local. */
  local: number;
  /** For a resolved capture: the outermost wrapper and the part's inner start. */
  wrapper: BNode | null;
  wIn: number;
  uInner: number;
  /** Each node's local time on the way down to the track (or the wrapper) at the moment. */
  along: Map<BNode, number>;
  /** For a resolved capture: each node's time from the wrapper's child down, at uInner. */
  inner: Map<BNode, number>;
}

/**
 * Each node's local time at the moment the node at the end of `path` is at
 * local time s, never before the placement's start or a start cut above.
 * At every node it is the latest of: s mapped up; the placement's start
 * mapped down; and every start cut mapped up (above it) or down (below it).
 */
function timesAlong(
  path: Ancestor[],
  target: BNode,
  s: number
): Map<BNode, number> {
  const nodes = [...path.map((a) => a.node), target];
  const n = nodes.length;
  const best: number[] = new Array<number>(n).fill(-Infinity);
  const offer = (from: number, t: number) => {
    // Map t at level `from` to every level, up and down.
    let u = t;
    best[from] = Math.max(best[from]!, u);
    for (let j = from - 1; j >= 0; j--) {
      u = upOne(path[j]!, u);
      best[j] = Math.max(best[j]!, u);
    }
    u = t;
    for (let j = from + 1; j < n; j++) {
      u = downOne(path[j - 1]!, u);
      best[j] = Math.max(best[j]!, u);
    }
  };
  // s at the target, up only.
  let u = s;
  best[n - 1] = s;
  for (let j = n - 2; j >= 0; j--) {
    u = upOne(path[j]!, u);
    best[j] = Math.max(best[j]!, u);
  }
  const raw = [...best];
  offer(0, 0);
  path.forEach((a, i) => {
    if (a.node.kind === 'at' && a.node.offset < 0) {
      // The cut is the at node's local 0, and its child's -offset.
      let v = 0;
      for (let j = i - 1; j >= 0; j--) {
        v = upOne(path[j]!, v);
        best[j] = Math.max(best[j]!, v);
      }
      best[i] = Math.max(best[i]!, 0);
      v = -a.node.offset;
      for (let j = i + 1; j < n; j++) {
        best[j] = Math.max(best[j]!, v);
        if (j < n - 1) v = downOne(path[j]!, v);
      }
    }
  });
  // Where nothing moved it, the time is s mapped up, exactly.
  const out = new Map<BNode, number>();
  const exact = best.every((b, i) => b === raw[i]);
  nodes.forEach((node, i) => out.set(node, exact ? raw[i]! : best[i]!));
  return out;
}

/** §5.4.3: a part's capture moment, from its path. */
function momentOf(P: Placement, part: BPart): Moment {
  const path = pathTo(P.root, part.track)!;
  const w = path.findIndex(
    (a) => a.node.kind === 'repeat' || a.node.kind === 'reverse'
  );
  if (w < 0) {
    const along = timesAlong(path, part.track, part.track.s);
    return {
      local: along.get(P.root)!,
      wrapper: null,
      wIn: 0,
      uInner: 0,
      along,
      inner: new Map(),
    };
  }
  const wrapper = path[w]!.node;
  const along = timesAlong(path.slice(0, w), wrapper, 0);
  // The part's start in the wrapper's child frame: copy 0, reverse reflected.
  const inner = new Map<BNode, number>();
  let u = part.track.s;
  inner.set(part.track, u);
  for (let j = path.length - 1; j > w; j--) {
    const a = path[j]!;
    u = a.node.kind === 'repeat' ? u : upOne(a, u);
    inner.set(a.node, u);
  }
  return {
    local: along.get(P.root)!,
    wrapper,
    wIn: along.get(wrapper)!,
    uInner: u,
    along,
    inner,
  };
}

/** §5.2: `reverse(a)` at t is `a` at d - t, so what fills forwards in `a` fills backwards in it. */
function flip(items: RItem[]): RItem[] {
  return items.map((it) => ({ ...it, fwd: it.bwd, bwd: it.fwd }));
}

function orderKids(
  kids: { start: number; items: RItem[] }[],
  t: number
): RItem[] {
  const started: number[] = [];
  const waiting: number[] = [];
  kids.forEach((k, i) => (k.start <= t ? started : waiting).push(i));
  started.sort((a, b) => kids[a]!.start - kids[b]!.start || a - b);
  waiting.sort((a, b) => kids[b]!.start - kids[a]!.start || b - a);
  return [...waiting, ...started].flatMap((i) => kids[i]!.items);
}

export class Reference {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  /** The stack of a node (§5.4.2), with an optional sentinel node. */
  stack(
    P: Placement,
    node: BNode,
    t: number,
    chan: Channel,
    sentinel: BNode | null,
    beforeW: Set<BNode>,
    along?: Map<BNode, number>,
    fz?: number
  ): RItem[] {
    if (node === sentinel) {
      return [
        {
          part: null,
          sentinel: true,
          replace: false,
          fwd: true,
          bwd: true,
          needs: false,
          value: () => BASELINE,
        },
      ];
    }
    // On the way down to a capture, a node on the path is at its exact time.
    const kid = (
      n: BNode,
      u: number,
      bw = beforeW,
      f: number | undefined = undefined
    ) => this.stack(P, n, along?.get(n) ?? u, chan, sentinel, bw, along, f);
    const sub = (by: (x: number) => number) =>
      fz === undefined ? undefined : by(fz);
    switch (node.kind) {
      case 'track': {
        const out: RItem[] = [];
        for (const part of node.parts) {
          if (part.chan !== chan) continue;
          // R4: a captured value never shows before its moment W.
          const blocked = beforeW.size > 0;
          const startC = part.start.k === 'c' || part.start.k === 'c+';
          // A relative start makes every value depend on the capture: a
          // base it cannot add to shows the captured value (§5.3.3).
          const endC =
            part.end.k === 'c' || part.end.k === 'c+' || part.start.k === 'c+';
          const bwd = part.bwd && !(blocked && startC);
          const fwd = part.fwd && !(blocked && endC);
          // §4.5: an add chain of array keyframes gives one segment at a
          // time; a segment a later one follows ends before its end.
          const present =
            (node.s <= t && (t < node.e || (!part.openEnd && t === node.e))) ||
            (t > node.e && fwd && !part.openEnd) ||
            (t < node.s && bwd && !part.openStart);
          if (!present) continue;
          // §5.3.5: where the ease gives no finite number, the track is left out.
          if (
            node.s < t &&
            t < node.e &&
            part.start.k !== 'none' &&
            !Number.isFinite(part.ease((t - node.s) / (node.e - node.s)))
          )
            continue;
          // §5.12: a morph beyond an eased progress of ±1e150 is left out,
          // unless its check failed, which makes it discrete there too.
          // Authored ends passed the check at bind; a capture's check is
          // asked where the composition reaches the item (leftOut). Before
          // W it is left out below, unread.
          let leftOut: (() => boolean) | undefined;
          if (
            part.morph &&
            node.s < t &&
            t < node.e &&
            !(
              Math.abs(part.ease((t - node.s) / (node.e - node.s))) <=
              MORPH_PROGRESS_MAX
            )
          ) {
            if (!part.needsCapture) continue;
            leftOut = () => this.captured(P, part).morph?.ok === true;
          }
          // §4.3: where a value map throws or gives no finite number, the
          // track is left out too. Its ends were mapped at bind.
          if (part.map && node.s < t && t < node.e) {
            const m = part.map;
            const ep = part.ease((t - node.s) / (node.e - node.s));
            let r: unknown;
            try {
              r = m.fn(m.from + (m.to - m.from) * ep, m.i, m.n);
            } catch {
              continue;
            }
            if (typeof r !== 'number' || !Number.isFinite(r)) continue;
          }
          const shown =
            t < node.s
              ? startC
              : t > node.e
                ? endC
                : node.s === node.e || t >= node.e
                  ? endC
                  : t <= node.s
                    ? startC
                    : startC || endC;
          if (blocked && node.s <= t && t <= node.e && shown) continue;
          out.push({
            part,
            sentinel: false,
            replace: part.compose === 'replace',
            fwd,
            bwd,
            needs: shown,
            ...(leftOut && { out: leftOut }),
            // A morph pairs afresh at every value: no cache (§5.4.5).
            value: () =>
              evalPart(
                part,
                t,
                (p) => this.captured(P, p),
                undefined,
                undefined,
                undefined,
                true
              ),
          });
        }
        return out;
      }
      case 'marker':
      case 'hold':
        return [];
      case 'seq':
        return orderKids(
          node.children.map((c, i) => ({
            start: node.offsets[i]! + c.lead,
            items: kid(
              c,
              t - node.offsets[i]!,
              beforeW,
              sub((x) => x - node.offsets[i]!)
            ),
          })),
          t
        );
      case 'par':
        return orderKids(
          node.children.map((c) => ({
            start: c.lead,
            items: kid(c, t, beforeW, fz),
          })),
          t
        );
      case 'at': {
        // A finish before the cut: no loop inside has started.
        const f = sub((x) =>
          node.offset < 0 && x - node.offset < -node.offset
            ? -Infinity
            : x - node.offset
        );
        const u = along?.get(node.child) ?? t - node.offset;
        if (node.offset >= 0) return kid(node.child, u, beforeW, f);
        const cut = -node.offset;
        if (u >= cut) return kid(node.child, u, beforeW, f);
        // Frozen at the cut, before every capture moment inside: no captured values.
        return this.stack(
          P,
          node.child,
          cut,
          chan,
          sentinel,
          new Set([...beforeW, node]),
          along,
          f
        ).filter((it) => it.sentinel || it.bwd);
      }
      case 'repeat':
      case 'reverse': {
        // In a finish's virtual run a loop is frozen at the finish, or out.
        if (node.kind === 'repeat' && node.k === Infinity && fz !== undefined)
          return fz >= node.lead
            ? this.stack(P, node, fz, chan, sentinel, beforeW, along)
            : [];
        // Before its W, an outermost wrapper's resolved starts do not fill backwards.
        let bw = beforeW;
        const parts = P.captureParts.filter(
          (p) => momentOf(P, p).wrapper === node
        );
        if (parts.length > 0 && t < momentOf(P, parts[0]!).wIn)
          bw = new Set([...beforeW, node]);
        if (node.kind === 'reverse')
          return flip(kid(node.child, node.d - t, bw));
        const d = node.child.d;
        const p = d + node.gap;
        let i: number;
        let u: number;
        if (along?.has(node.child)) {
          i = 0;
          u = along.get(node.child)!;
        } else if (node.k === Infinity) {
          if (t < 0) {
            i = 0;
            u = t;
          } else {
            i = Math.floor(t / p);
            u = t - i * p;
            if (u < 0) {
              i--;
              u += p;
            } else if (u >= p) {
              i++;
              u -= p;
            }
          }
        } else {
          const last = Math.ceil(node.k) - 1;
          i = Math.min(Math.max(Math.floor(t / p), 0), last);
          u = t - i * p;
          if (u >= p && i < last) {
            i++;
            u -= p;
          }
        }
        const odd = node.yoyo && i % 2 === 1;
        const last = node.k !== Infinity && i === Math.ceil(node.k) - 1;
        const end = last ? (node.k - Math.ceil(node.k) + 1) * d : d;
        // Past a reversed copy's end: the child where the copy stopped,
        // frozen, its own forward fills, not flipped.
        if (odd && u > end)
          return kid(node.child, d - end, bw).filter(
            (it) => it.sentinel || it.fwd
          );
        if (odd) return flip(kid(node.child, d - u, bw));
        if (last && u > end)
          return kid(node.child, end, bw).filter((it) => it.sentinel || it.fwd);
        return kid(node.child, u, bw);
      }
      case 'speed':
        return kid(
          node.child,
          t * node.f,
          beforeW,
          sub((x) => x * node.f)
        );
      case 'warp':
        return kid(node.child, warpForward(t, node.D, node.ease, node.child.d));
    }
  }

  /** §5.4.4: the after-end state when finished at local c. */
  finishStack(P: Placement, node: BNode, c: number, chan: Channel): RItem[] {
    if (node.d !== Infinity)
      return this.stack(P, node, Infinity, chan, null, new Set());
    switch (node.kind) {
      case 'repeat':
        // A loop has started when its child has (§5.4.2).
        return c >= node.lead
          ? this.stack(P, node, c, chan, null, new Set())
          : [];
      case 'seq':
        return orderKids(
          node.children.map((ch, i) => ({
            start: node.offsets[i]! + ch.lead,
            items: this.finishStack(P, ch, c - node.offsets[i]!, chan),
          })),
          Infinity
        );
      case 'par':
        return orderKids(
          node.children.map((ch) => ({
            start: ch.lead,
            items: this.finishStack(P, ch, c, chan),
          })),
          Infinity
        );
      case 'at': {
        // Finite parts go past their ends; before a start cut no loop has started.
        const u = c - node.offset;
        return this.finishStack(
          P,
          node.child,
          node.offset < 0 && u < -node.offset ? -Infinity : u,
          chan
        );
      }
      case 'speed':
        return this.finishStack(P, node.child, c * node.f, chan);
      default:
        return [];
    }
  }

  compose(items: RItem[], chan: Channel): Sampled {
    return this.composeK(items, chan).v;
  }

  /** The composite, and the kind it adds with when folded into one item. */
  composeK(items: RItem[], chan: Channel): { v: Sampled; k: Value | null } {
    // The highest replace that is not left out, asked from the top down.
    let top = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (!it.sentinel && it.replace && !it.out?.()) {
        top = i;
        break;
      }
    }
    // A unitless zero takes the kind of its track's first other authored
    // value or relative amount; the delta must add to that kind.
    const zero = (x: Value) => x.type === 'number' && x.n === 0;
    const kind = (part: BPart | null, x: Value): Value => {
      if (!part || !zero(x)) return x;
      const others = [part.start, part.end].flatMap((e) =>
        e.k === 'v' ? [e.v] : e.k === 'c+' || e.k === 's+' ? [e.amount] : []
      );
      return others.find((o) => !zero(o)) ?? x;
    };
    let v: Sampled = top >= 0 ? items[top]!.value() : BASELINE;
    let k: Value | null =
      v === BASELINE
        ? chan.base
        : items[top]!.kind !== undefined
          ? items[top]!.kind!
          : kind(items[top]!.part, v);
    for (const it of items.slice(top + 1)) {
      if (it.sentinel || it.replace || it.out?.()) continue;
      const d = it.value();
      if (d === BASELINE) continue;
      const b = v === BASELINE ? chan.base : v;
      if (b === null || k === null) continue;
      const dk = kind(it.part, d);
      if (!addsTo(k, dk, chan.isScale)) continue;
      // A sum is written with the adding track's precision (§5.3.1).
      v = withPrecision(addValue(b, d, chan.isScale), d.precision);
      if (zero(k)) k = dk;
    }
    return { v, k: v === BASELINE ? chan.base : k };
  }

  placementItems(P: Placement, chan: Channel, T: number): RItem[] {
    const c = P.control && P.control.at <= T ? P.control : null;
    if (!c) return this.stack(P, P.root, T - P.at, chan, null, new Set());
    if (c.kind === 'release') return [];
    if (c.kind === 'cancel')
      return this.stack(P, P.root, c.at - P.at, chan, null, new Set());
    return this.finishStack(P, P.root, c.at - P.at, chan);
  }

  #periodAt(T: number): Period | null {
    let found: Period | null = null;
    for (const p of this.#core.periods) if (p.at <= T) found = p;
    return found;
  }

  /** The channel at T over a period's placements with at <= T, below `before`. */
  composite(
    chan: Channel,
    T: number,
    period: Period | null,
    before?: Placement
  ): Sampled {
    return this.compositeK(chan, T, period, before).v;
  }

  compositeK(
    chan: Channel,
    T: number,
    period: Period | null,
    before?: Placement
  ): { v: Sampled; k: Value | null } {
    if (!period) return { v: BASELINE, k: chan.base };
    const items: RItem[] = [];
    for (const P of period.placements) {
      if (P === before) break;
      if (P.at > T) continue;
      items.push(...this.placementItems(P, chan, T));
    }
    return this.composeK(items, chan);
  }

  /** §5.4.3, computed every time. */
  #active = new Set<BPart>();

  /** A capture with what it decides for its part (§5.3.3). */
  captured(P: Placement, part: BPart): Captured {
    const value = this.capture(P, part);
    return { value, ...decideEnds(part, value) };
  }

  capture(P: Placement, part: BPart): Value {
    if (this.#active.has(part))
      throw new Error(
        `reference: capture cycle at part ${part.id} (${part.spec.prop})`
      );
    this.#active.add(part);
    try {
      // Stored with at most one level of fallback, as the library stores
      // it (§5.4.3); the value written is the same either way.
      // A captured keyword's stand-in replaces it (§4.3). It is kept with
      // the track's precision (§5.3.1).
      const p = part.spec.precision;
      return withPrecision(
        keywordStart(
          part,
          flattenFallback(part.chan, withPrecision(this.#capture(P, part), p))
        ),
        p
      );
    } finally {
      this.#active.delete(part);
    }
  }

  #capture(P: Placement, part: BPart): Value {
    const mo = momentOf(P, part);
    const m = P.at + mo.local;
    const fin =
      P.control?.kind === 'finish' && P.control.at <= m ? P.control.at : null;
    // The stack below as one item, of the kind of its composite.
    const lower = (chan: Channel, time: number): RItem => {
      const { v, k } = this.compositeK(chan, fin ?? time, P.period, P);
      return {
        kind: k,
        part: null,
        sentinel: false,
        replace: true,
        fwd: true,
        bwd: true,
        needs: false,
        value: () => v,
      };
    };
    // A finish's virtual run: loops frozen at the finish (§5.4.3).
    const fz = fin === null ? undefined : fin - P.at;
    const chan = part.chan;
    let v: Sampled;
    if (!mo.wrapper) {
      const own = this.stack(
        P,
        P.root,
        mo.local,
        chan,
        part.track,
        new Set(),
        mo.along,
        fz
      );
      v = this.compose(
        [
          lower(chan, m),
          ...own.slice(
            0,
            own.findIndex((i) => i.sentinel)
          ),
        ],
        chan
      );
    } else {
      const outside = this.stack(
        P,
        P.root,
        mo.local,
        chan,
        mo.wrapper,
        new Set(),
        mo.along,
        fz
      );
      const base = this.composeK(
        [
          lower(chan, m),
          ...outside.slice(
            0,
            outside.findIndex((i) => i.sentinel)
          ),
        ],
        chan
      );
      const inner = this.stack(
        P,
        (mo.wrapper as { child: BNode }).child,
        mo.uInner,
        chan,
        part.track,
        new Set(),
        mo.inner
      );
      const cut = inner.findIndex((i) => i.sentinel);
      // Everything below, except values that need a capture not yet resolved.
      const readable = inner.slice(0, cut).filter((it) => {
        if (!it.part || !it.needs) return true;
        const u = momentOf(P, it.part).uInner;
        return u < mo.uInner || (u === mo.uInner && it.part.id < part.id);
      });
      v = this.compose(
        [
          {
            part: null,
            sentinel: false,
            replace: true,
            fwd: true,
            bwd: true,
            needs: false,
            value: () => base.v,
            kind: base.k,
          },
          ...readable,
        ],
        chan
      );
    }
    if (v !== BASELINE) return v;
    if (chan.base) return chan.base;
    return part.end.k === 'v'
      ? part.end.v
      : part.start.k === 'v'
        ? part.start.v
        : { type: 'number', n: 0 };
  }

  /** §5.4.5. */
  sample(T: number): Map<Channel, Sampled> {
    const out = new Map<Channel, Sampled>();
    const period = this.#periodAt(T);
    if (!period) return out;
    const chans: Channel[] = [];
    for (const P of period.placements) {
      if (P.at > T) continue;
      for (const c of P.chans) if (!chans.includes(c)) chans.push(c);
    }
    for (const c of chans) out.set(c, this.composite(c, T, period));
    return out;
  }
}
