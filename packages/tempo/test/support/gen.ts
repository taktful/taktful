import type { Animation } from '../../src/anim.ts';
import {
  at,
  createProgram,
  delay,
  from,
  fromTo,
  hold,
  loop,
  marker,
  par,
  repeat,
  reverse,
  seq,
  set,
  speed,
  timeline,
  to,
  warp,
  type Placed,
  type Program,
} from '../../src/index.ts';
import { BASELINE, type BNode, type Sampled } from '../../src/model.ts';
import { morph, type MorphOptions } from '../../src/morph.ts';
import { formatValue } from '../../src/values.ts';
import type { Channel } from '../../src/channels.ts';

/** Random animations from every constructor and random programs (§6.1). */

export type R = () => number;
export const pick = <T>(r: R, xs: readonly T[]): T =>
  xs[Math.floor(r() * xs.length)]!;
export const int = (r: R, lo: number, hi: number) =>
  lo + Math.floor(r() * (hi - lo + 1));

const EASES = [
  'linear',
  'inQuad',
  'outCubic',
  'inOutSine',
  'outBack',
  'inOutExpo',
] as const;
const WARP_EASES = ['linear', 'inQuad', 'outCubic', 'inOutSine'] as const;

interface World {
  A: { x: number; y: number };
  B: { x: number; y: number };
  /** How array keyframes are written: relative middle values (default), or the equivalent absolute ones. */
  arrays?: 'relative' | 'absolute';
  /** Whether tweens may have value maps (§4.3), some failing between their ends. */
  maps?: boolean;
  /** Whether tweens may morph the targets' `d` (§5.12); the targets then have one. */
  morphs?: boolean;
}

/**
 * Paths for morphs (§5.12): squares and triangles both ways, a ring with a
 * hole, two dots, an open line, circles of arcs and a cusp cubic; and
 * `none`, which a plain `set` writes so a capture after a control can fail.
 */
const PATHS = [
  'M0 0 L100 0 L100 100 L0 100 Z',
  'M100 100 L0 100 L0 0 L100 0 Z',
  'M50 0 L100 100 L0 100 Z',
  'M0 0 L200 0 L200 200 L0 200 Z M50 50 L50 150 L150 150 L150 50 Z',
  'M20 100 L80 100 L80 160 L20 160 Z M160 100 L200 100 L200 140 L160 140 Z',
  'M20 80 Q100 160 180 80',
  'M60 100 A40 40 0 1 1 140 100 A40 40 0 1 1 60 100 Z',
  'M1 0 C-60 0 300 0 900 0',
] as const;

/** Morph options: the default, each rule, keep, and plans that fit or go stale. */
const MORPH_OPTIONS: readonly MorphOptions[] = [
  {},
  {},
  { fillRule: 'evenodd' },
  { fillRule: 'none' },
  { orient: 'keep' },
  {
    match: [
      [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
      ],
    ],
  },
  {
    order: [0],
    match: [
      [
        [0, 2],
        [0.5, 0],
        [1, 0.5],
        [2, 1],
        [3, 1.75],
      ],
    ],
    segments: { from: [4], to: [3] },
  },
  {
    order: [0],
    segments: { from: [4], to: [4] },
    closed: { from: [true], to: [true] },
    reverse: { from: [false], to: [true] },
  },
];

/**
 * Value maps (§4.3), pure and finite at whole numbers, where the ends are:
 * one squares, one uses the index and count, one is NaN and one throws on
 * parts of the range between them.
 */
const MAPS: readonly ((v: number, i: number, n: number) => number)[] = [
  (v) => (v * v) / 100,
  (v, i, n) => Math.round(v / 10) * 10 + i * 7 - n,
  (v) => (!Number.isInteger(v) && Math.abs(v % 7) < 1.5 ? NaN : v * 2),
  (v) => {
    if (!Number.isInteger(v) && Math.abs(v % 11) < 2) throw new Error('hole');
    return -v;
  },
];

/**
 * Array keyframes from an authored first value, as two equivalent arrays:
 * one with some later values relative to the one before, one all absolute.
 */
function genArray(r: R): { relative: (number | string)[]; absolute: number[] } {
  const n = int(r, 3, 5);
  const absolute = [int(r, -100, 100)];
  const relative: (number | string)[] = [absolute[0]!];
  for (let i = 1; i < n; i++) {
    const prev = absolute[i - 1]!;
    const d = int(r, -80, 80);
    absolute.push(prev + d);
    relative.push(r() < 0.7 ? (d < 0 ? `-=${-d}` : `+=${d}`) : prev + d);
  }
  return { relative, absolute };
}

export function genTween(r: R, w: World): Animation {
  const targets = r() < 0.2 ? [w.A, w.B] : pick(r, [w.A, w.B]);
  const prop = pick(r, ['x', 'y'] as const);
  const duration = pick(r, [0, 50, 100, 150, 200]);
  const opts: Record<string, unknown> = {
    duration,
    ease: pick(r, EASES),
  };
  if (r() < 0.3) opts.delay = pick(r, [20, 100]);
  if (Array.isArray(targets) && r() < 0.7) opts.stagger = pick(r, [30, 60]);
  if (r() < 0.2) {
    opts.iterations = pick(r, [2, 1.5, 3]);
    opts.yoyo = r() < 0.5;
    if (r() < 0.5) opts.gap = 40;
  }
  const v = () => int(r, -100, 100);
  const kinds = [
    'to',
    'to',
    'from',
    'fromTo',
    'fromTo',
    'set',
    'rel',
    'arr',
    'add',
    'none',
  ] as const;
  const path = () => pick(r, PATHS);
  const mo = () => morph(pick(r, MORPH_OPTIONS));
  switch (
    pick(
      r,
      w.morphs
        ? ([
            ...kinds,
            'morphTo',
            'morphTo',
            'morphFromTo',
            'morphFrom',
            'setPath',
            'setNone',
          ] as const)
        : w.maps
          ? ([...kinds, 'map', 'map', 'mapAdd'] as const)
          : kinds
    )
  ) {
    case 'morphTo':
      return to(targets, { d: { to: path(), morph: mo() }, ...opts });
    case 'morphFromTo':
      return fromTo(
        targets,
        { d: path() },
        {
          d: { to: path(), morph: mo() },
          ...opts,
          fill: pick(r, ['auto', 'both', 'forwards', 'backwards']),
        }
      );
    case 'morphFrom':
      return from(targets, { d: { from: path(), morph: mo() }, ...opts });
    case 'setPath':
      return set(targets, { d: path() });
    case 'setNone':
      return set(targets, { d: 'none' });
    case 'map':
      return to(targets, {
        [prop]: { from: v(), to: v(), map: pick(r, MAPS) },
        ...opts,
        fill: pick(r, ['auto', 'both', 'backwards', 'forwards', 'none']),
      });
    case 'mapAdd':
      return to(targets, {
        [prop]: { from: v(), to: v(), map: pick(r, MAPS) },
        compose: 'add',
        ...opts,
      });
    case 'to':
      return to(targets, { [prop]: v(), ...opts });
    case 'from':
      return from(targets, { [prop]: v(), ...opts });
    case 'fromTo':
      return fromTo(
        targets,
        { [prop]: v() },
        {
          [prop]: v(),
          ...opts,
          fill: pick(r, ['auto', 'both', 'forwards', 'backwards']),
        }
      );
    case 'set':
      return set(targets, {
        [prop]: v(),
        delay: (opts.delay as number | undefined) ?? 0,
      });
    case 'rel':
      return to(targets, { [prop]: `+=${int(r, 1, 50)}`, ...opts });
    case 'arr': {
      const a = genArray(r);
      const fill = pick(r, ['auto', 'both', 'backwards', 'forwards'] as const);
      return to(targets, {
        [prop]: w.arrays === 'absolute' ? a.absolute : a.relative,
        ...opts,
        fill,
      });
    }
    case 'add':
      return to(targets, { [prop]: v(), compose: 'add', ...opts });
    case 'none':
      return to(targets, { [prop]: v(), ...opts, fill: 'none' });
  }
}

export function genAnim(r: R, w: World, depth: number): Animation {
  if (depth <= 0 || r() < 0.3) return genTween(r, w);
  const sub = () => genAnim(r, w, depth - 1);
  const finite = (): Animation => {
    for (;;) {
      const a = sub();
      if (a.duration !== Infinity) return a;
    }
  };
  switch (
    pick(r, [
      'seq',
      'par',
      'at',
      'delay',
      'repeat',
      'loop',
      'reverse',
      'speed',
      'warp',
      'timeline',
      'marker',
    ] as const)
  ) {
    case 'seq':
      return seq(
        finite(),
        int(r, 0, 1) ? hold(pick(r, [0, 50])) : finite(),
        sub()
      );
    case 'par':
      return par(sub(), sub());
    case 'at':
      return at(pick(r, [-80, -30, 0, 60]), sub());
    case 'delay':
      return delay(sub(), pick(r, [0, 70]));
    case 'repeat':
      return repeat(finite(), {
        iterations: pick(r, [2, 2.5, 1.3, 3]),
        yoyo: r() < 0.5,
        gap: pick(r, [0, 30]),
      });
    case 'loop':
      return loop(finite(), { yoyo: r() < 0.5, gap: pick(r, [0, 25]) });
    case 'reverse':
      return reverse(finite());
    case 'speed':
      return speed(sub(), pick(r, [0.5, 2, 1.5]));
    case 'warp':
      return warp(finite(), pick(r, [100, 300]), pick(r, WARP_EASES));
    case 'timeline': {
      let tl = timeline({ defaults: { duration: 100, ease: 'linear' } });
      tl = tl.add(finite());
      tl = tl.to(
        pick(r, [w.A, w.B]),
        { x: int(r, -50, 50) },
        pick(r, ['<', '>', '-=50', '+=20', 30])
      );
      if (r() < 0.5) tl = tl.add(sub(), pick(r, ['<+=10', 0, 120]));
      return tl;
    }
    case 'marker':
      return seq(marker('m'), sub());
  }
}

const BIG = [1, 3, 1e3, 1e7, 2 ** 20, 2 ** 24, 2 ** 30, 12345.678, 0.1];

/**
 * Deep trees with large magnitudes, for quiet times (§5.4.6, §6 item 19):
 * cancelling pairs `at(-o, at(o, x))`, start cuts, long `seq` holds, odd
 * speeds, warps that squeeze or stretch by 2^20 and more, `reverse`, and
 * `repeat` up to 2^20 + 0.5 copies, over 0.5 ms to 2^20 ms tweens that
 * mostly let go.
 */
export function genDeep(r: R, target: object, depth: number): Animation {
  if (depth <= 0 || r() < 0.15) {
    const d = pick(r, [0.5, 1, 3, 1e-3, 1e3, 1e7, 2 ** 20, 0.1, 1 / 3]);
    const fill = pick(r, ['none', 'none', 'none', 'backwards'] as const);
    return fromTo(
      target,
      { x: int(r, 1, 50) },
      { x: int(r, 51, 100), duration: d, fill, ease: 'linear' }
    );
  }
  const child = () => genDeep(r, target, depth - 1);
  switch (
    pick(r, [
      'pair',
      'at',
      'seq',
      'par',
      'speed',
      'warp',
      'reverse',
      'repeat',
    ] as const)
  ) {
    case 'pair': {
      const o = pick(r, BIG) * (r() < 0.5 ? 1 : 1 + r());
      return at(-o, at(o, child()));
    }
    case 'at':
      return at((r() < 0.5 ? -1 : 1) * pick(r, BIG) * r(), child());
    case 'seq':
      return seq(hold(pick(r, BIG)), child());
    case 'par':
      return par(child(), hold(pick(r, [0, 1, 1e7])));
    case 'speed':
      return speed(
        child(),
        pick(r, [
          3,
          7 / 3,
          1 / 3,
          0.1,
          Math.PI * 1e-3,
          2 ** 20,
          2 ** -20,
          1.0000001,
        ])
      );
    case 'warp': {
      const c = child();
      const f = pick(r, [2 ** -20, 2 ** -24, 2 ** 20, 2 ** 24, 1 / 3, 1]);
      try {
        return warp(c, Math.max(1e-300, c.duration * f), 'linear');
      } catch {
        return c; // a duration warp refuses
      }
    }
    case 'reverse':
      return reverse(child());
    case 'repeat':
      return repeat(child(), {
        iterations: pick(r, [2, 2.5, 3.3, 2 ** 20 + 0.5]),
        yoyo: r() < 0.5,
        gap: pick(r, [0, 1, 2 ** 20]),
      });
  }
}

/** A random program: placements at increasing times, with controls and resets. */
export function genProgram(
  r: R,
  w: World,
  afterAppend?: (program: Program, t: number) => void
): { program: Program; times: number[] } {
  const program = createProgram();
  const placed: Placed[] = [];
  const times: number[] = [];
  let t = 0;
  const n = int(r, 1, 4);
  for (let i = 0; i < n; i++) {
    t += pick(r, [0, 0, 40, 100, 250]);
    const what =
      i === 0
        ? 'place'
        : pick(r, [
            'place',
            'place',
            'place',
            'finish',
            'cancel',
            'release',
            'reset',
          ] as const);
    try {
      if (what === 'place') {
        placed.push(program.place(genAnim(r, w, 3), { at: t }));
      } else if (what === 'reset') {
        program.reset({ at: t });
      } else if (placed.length) {
        program[what](pick(r, placed), { at: t });
      }
      times.push(t);
      afterAppend?.(program, t);
    } catch (e) {
      if (!(
        e instanceof Error &&
        /build|bind|TempoError/.test(
          `${e.name} ${(e as { code?: string }).code}`
        )
      ))
        throw e;
    }
  }
  return { program, times };
}

/** Interval ends of every track, mapped out roughly, for boundary samples. */
export function boundaries(
  node: BNode,
  map: (t: number) => number,
  out: number[]
): void {
  switch (node.kind) {
    case 'track':
      out.push(map(node.s), map(node.e));
      return;
    case 'seq':
      node.children.forEach((c, i) =>
        boundaries(c, (t) => map(t + node.offsets[i]!), out)
      );
      return;
    case 'par':
      for (const c of node.children) boundaries(c, map, out);
      return;
    case 'at':
      out.push(map(0), map(-node.offset));
      boundaries(node.child, (t) => map(t + node.offset), out);
      return;
    case 'repeat': {
      const d = node.child.d;
      const p = d + node.gap;
      const copies = node.k === Infinity ? 4 : Math.ceil(node.k);
      for (let i = 0; i < Math.min(copies, 4); i++) {
        const odd = node.yoyo && i % 2 === 1;
        out.push(map(i * p), map(i * p + d));
        boundaries(node.child, (t) => map(i * p + (odd ? d - t : t)), out);
      }
      if (node.k !== Infinity) out.push(map(node.d));
      return;
    }
    case 'reverse':
      boundaries(node.child, (t) => map(node.d - t), out);
      return;
    case 'speed':
      boundaries(node.child, (t) => map(t / node.f), out);
      return;
    case 'warp':
      out.push(map(node.D));
      boundaries(
        node.child,
        (t) => map((t / Math.max(node.child.d, 1)) * node.D),
        out
      );
      return;
    default:
      return;
  }
}

export function key(m: Map<Channel, Sampled>): Record<string, string> {
  // Sorted, so the order channels come in does not matter.
  const entries: [string, string][] = [];
  for (const [c, v] of m) {
    const id = (c.target as { id?: string }).id ?? '?';
    entries.push([
      `${id}.${c.name}`,
      v === BASELINE ? 'baseline' : formatValue(v),
    ]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

export function sampleTimes(r: R, program: Program, times: number[]): number[] {
  const bs: number[] = [...times];
  for (const e of program.core.entries) {
    if (e.kind === 'place') boundaries(e.root, (t) => t + e.at, bs);
  }
  const eps = 0.001;
  const out = new Set<number>();
  for (const b of bs) {
    if (!Number.isFinite(b)) continue;
    out.add(b);
    out.add(b - eps);
    out.add(b + eps);
  }
  for (let i = 0; i < 6; i++) out.add(r() * 1500);
  out.add(3600 * 1000 + 17);
  return [...out].filter((t) => t >= 0);
}

export function world(): World {
  const A = { x: 0, y: 0 } as World['A'] & { id: string };
  const B = { x: 10, y: -5 } as World['B'] & { id: string };
  Object.defineProperty(A, 'id', { value: 'A', enumerable: false });
  Object.defineProperty(B, 'id', { value: 'B', enumerable: false });
  return { A, B };
}

/** A world whose targets also hold path data, for morphs (§5.12). */
export function morphWorld(): World {
  const w = world();
  Object.assign(w.A, { d: PATHS[0] });
  Object.assign(w.B, { d: PATHS[2] });
  return { ...w, morphs: true };
}

export function shuffle<T>(r: R, xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
