import { describe, expect, test } from 'vitest';
import { createProgram, type Program } from '../src/program.ts';
import {
  at,
  delay,
  fromTo,
  hold,
  loop,
  par,
  repeat,
  reverse,
  seq,
  speed,
  timeline,
  to,
  warp,
  type Animation,
  type Placed,
} from '../src/index.ts';
import type { Channel } from '../src/channels.ts';
import { nextUp } from '../src/clock.ts';
import {
  compose,
  effectiveQuiet,
  letGoSwitches,
  stack,
  uncontrolledQuiet,
  type EvalContext,
  type Item,
} from '../src/evaluate.ts';
import type { BNode, Placement } from '../src/model.ts';
import { Reference } from './support/reference.ts';
import { rng } from './support/helpers.ts';
import { snapshot } from './support/live.ts';
import { DIRECTED, lg, placedAt } from './support/letgo-run.ts';
import {
  boundaries,
  genAnim,
  genDeep,
  genProgram,
  int,
  key,
  morphWorld,
  pick,
  sampleTimes,
  shuffle,
  world,
} from './support/gen.ts';

// §6.1 to §6.3: random animations from every constructor and random programs
// with controls and resets, checked against the reference evaluator.

describe('fuzz against the reference evaluator (§6.1)', () => {
  test('sample(T) equals the reference at boundaries ± ε and random times, from random first frames', () => {
    const r = rng(20261113);
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      const w = world();
      const seed = Math.floor(r() * 1e9);
      const { program, times } = genProgram(rng(seed), w);
      const ts = shuffle(r, sampleTimes(r, program, times));
      const ref = new Reference(program.core);
      for (const T of ts) {
        let want;
        try {
          want = key(ref.sample(T));
        } catch (e) {
          throw new Error(`seed ${seed}, T ${T}: ${(e as Error).message}`);
        }
        const got = key(program.core.sampleChannels(T));
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed}, T ${T}: library ${JSON.stringify(got)} reference ${JSON.stringify(want)}`
          );
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test('with value maps, some failing between their ends: sample(T) equals the reference (§4.3)', () => {
    const r = rng(20261117);
    let checked = 0;
    let mapped = 0;
    for (let n = 0; n < 300; n++) {
      const w = { ...world(), maps: true };
      const seed = Math.floor(r() * 1e9);
      const { program, times } = genProgram(rng(seed), w);
      for (const e of program.core.entries) {
        if (e.kind !== 'place') continue;
        const visit = (node: BNode): void => {
          if (node.kind === 'track') {
            if (node.parts.some((p) => p.map)) mapped++;
          } else if ('children' in node) node.children.forEach(visit);
          else if ('child' in node) visit(node.child);
        };
        visit(e.root);
      }
      const ts = shuffle(r, sampleTimes(r, program, times));
      const ref = new Reference(program.core);
      for (const T of ts) {
        const want = key(ref.sample(T));
        const got = key(program.core.sampleChannels(T));
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed}, T ${T}: library ${JSON.stringify(got)} reference ${JSON.stringify(want)}`
          );
        }
        checked++;
      }
      // Written values do not depend on the order of seeks.
      if (n % 5 === 0) {
        const states: Record<number, string>[] = [];
        for (const backward of [false, true]) {
          const w2 = { ...world(), maps: true };
          const g = genProgram(rng(seed), w2);
          let order = sampleTimes(rng(seed + 1), g.program, g.times).sort(
            (a, b) => a - b
          );
          if (backward) order = order.reverse();
          const out: Record<number, string> = {};
          for (const T of order) {
            g.program.write(T);
            out[T] = snapshot([w2.A, w2.B]);
          }
          states.push(out);
        }
        expect(states[1]).toEqual(states[0]);
      }
    }
    expect(checked).toBeGreaterThan(2000);
    expect(mapped).toBeGreaterThan(100);
  });

  test('with morphs, some failing after a control: sample(T) equals the reference (§5.12)', () => {
    const r = rng(20261118);
    let checked = 0;
    let morphed = 0;
    let between = 0;
    for (let n = 0; n < 200; n++) {
      const seed = Math.floor(r() * 1e9);
      const w = morphWorld();
      const { program, times } = genProgram(rng(seed), w);
      for (const e of program.core.entries) {
        if (e.kind !== 'place') continue;
        const visit = (node: BNode): void => {
          if (node.kind === 'track') {
            if (node.parts.some((p) => p.morph)) morphed++;
          } else if ('children' in node) node.children.forEach(visit);
          else if ('child' in node) visit(node.child);
        };
        visit(e.root);
      }
      const ts = shuffle(r, sampleTimes(r, program, times));
      const ref = new Reference(program.core);
      for (const T of ts) {
        const want = key(ref.sample(T));
        const got = key(program.core.sampleChannels(T));
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed}, T ${T}: library ${JSON.stringify(got)} reference ${JSON.stringify(want)}`
          );
        }
        for (const v of Object.values(got)) if (/\dC-?\d/.test(v)) between++;
        checked++;
      }
      // Written values do not depend on the order of seeks.
      if (n % 5 === 0) {
        const states: Record<number, string>[] = [];
        for (const backward of [false, true]) {
          const w2 = morphWorld();
          const g = genProgram(rng(seed), w2);
          let order = sampleTimes(rng(seed + 1), g.program, g.times).sort(
            (a, b) => a - b
          );
          if (backward) order = order.reverse();
          const out: Record<number, string> = {};
          for (const T of order) {
            g.program.write(T);
            out[T] = JSON.stringify([w2.A, w2.B]);
          }
          states.push(out);
        }
        expect(states[1]).toEqual(states[0]);
      }
    }
    expect(checked).toBeGreaterThan(1500);
    expect(morphed).toBeGreaterThan(80);
    expect(between).toBeGreaterThan(200);
  }, 120_000);

  test('relative array keyframes from an authored value equal the absolute arrays (§4.3)', () => {
    const r = rng(20261114);
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      const seed = Math.floor(r() * 1e9);
      const rel = genProgram(rng(seed), { ...world(), arrays: 'relative' });
      const abs = genProgram(rng(seed), { ...world(), arrays: 'absolute' });
      expect(rel.times).toEqual(abs.times);
      for (const T of sampleTimes(rng(seed + 1), abs.program, abs.times)) {
        const got = key(rel.program.core.sampleChannels(T));
        const want = key(abs.program.core.sampleChannels(T));
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed}, T ${T}: relative ${JSON.stringify(got)} absolute ${JSON.stringify(want)}`
          );
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test('written values do not depend on the order of seeks (§6.2)', () => {
    const r = rng(42);
    for (let n = 0; n < 100; n++) {
      const seed = Math.floor(r() * 1e9);
      const results: Record<number, string>[] = [];
      for (const orderKind of [
        'forward',
        'backward',
        'repeated',
        'shuffled',
      ] as const) {
        const w = world();
        const { program, times } = genProgram(rng(seed), w);
        let ts = sampleTimes(rng(seed + 1), program, times).sort(
          (a, b) => a - b
        );
        if (orderKind === 'backward') ts = [...ts].reverse();
        if (orderKind === 'repeated') ts = [...ts, ...ts.reverse()];
        if (orderKind === 'shuffled') ts = shuffle(rng(seed + 2), ts);
        const states: Record<number, string> = {};
        for (const T of ts) {
          program.write(T);
          states[T] = snapshot([w.A, w.B]);
        }
        results.push(states);
      }
      for (const s of results.slice(1)) expect(s).toEqual(results[0]);
    }
  });

  test('appending an entry at c leaves every sample before c unchanged (§6.3)', () => {
    const r = rng(7);
    for (let n = 0; n < 150; n++) {
      const w = world();
      const seed = Math.floor(r() * 1e9);
      const rr = rng(seed);
      const { program, times } = genProgram(rr, w);
      const last = program.core.lastAt;
      const c = last + pick(rr, [0, 30, 200]);
      const before = sampleTimes(rr, program, times).filter((T) => T < c);
      const want = before.map((T) => key(program.core.sampleChannels(T)));
      try {
        const kind = pick(rr, [
          'place',
          'reset',
          'finish',
          'cancel',
          'release',
        ] as const);
        const placed = program.core.entries.filter(
          (e) => e.kind === 'place'
        ) as unknown as Placed[];
        if (kind === 'place') program.place(genAnim(rr, w, 2), { at: c });
        else if (kind === 'reset') program.reset({ at: c });
        else if (placed.length) program[kind](pick(rr, placed), { at: c });
      } catch (e) {
        if (!(e instanceof Error && 'code' in e)) throw e;
      }
      const got = before.map((T) => key(program.core.sampleChannels(T)));
      expect(got).toEqual(want);
    }
  });

  test('a write right after appends at its time equals a full write', () => {
    const r = rng(99);
    let compared = 0;
    for (let n = 0; n < 150; n++) {
      const w = world();
      genProgram(rng(Math.floor(r() * 1e9)), w, (program, t) => {
        program.write(t);
        const partial = snapshot([w.A, w.B]);
        program.restore();
        program.write(t);
        expect(snapshot([w.A, w.B])).toBe(partial);
        compared++;
      });
    }
    expect(compared).toBeGreaterThan(300);
  });

  test('reverse(a) at t is a at d - t, with fills swapped (§5.2, round 3, finding 7)', () => {
    const r = rng(5021);
    let checked = 0;
    const flags = (items: readonly Item[]) =>
      items.map((it) => [it.part?.id ?? null, it.fwd, it.bwd]);
    const swappedFlags = (items: readonly Item[]) =>
      items.map((it) => [it.part?.id ?? null, it.bwd, it.fwd]);
    for (let n = 0; n < 300; n++) {
      const w = world();
      const program = createProgram();
      let P: Placement;
      try {
        let a = genAnim(r, w, 3);
        while (a.duration === Infinity) a = genAnim(r, w, 3);
        program.place(reverse(a), { at: 0 });
        P = program.core.entries[0] as Placement;
      } catch (e) {
        if (e instanceof Error && 'code' in e) continue;
        throw e;
      }
      const root = P.root;
      if (root.kind !== 'reverse') throw new Error('expected a reverse root');
      const d = root.d;
      const bs: number[] = [];
      boundaries(root, (t) => t, bs);
      const ts = new Set<number>();
      for (const b of bs) for (const e of [0, -0.001, 0.001]) ts.add(b + e);
      for (let i = 0; i < 6; i++) ts.add(-200 + r() * (d + 400));
      // Before the wrapper's W (its start) a resolved capture shows nothing
      // (R4), which the identity does not cover.
      const capturing = P.captureParts.length > 0;
      const ev = program.core.evaluator;
      const ref = new Reference(program.core);
      for (const t of ts) {
        if (!Number.isFinite(t) || (capturing && t < 0)) continue;
        for (const chan of P.chans) {
          const ctx = ev.ctx(P);
          const whole = stack(root, t, chan, ctx);
          const inner = stack(root.child, d - t, chan, ctx);
          expect(flags(whole)).toEqual(swappedFlags(inner));
          expect(compose(whole, chan)).toEqual(compose(inner, chan));
          const rw = ref.stack(P, root, t, chan, null, new Set());
          const ri = ref.stack(P, root.child, d - t, chan, null, new Set());
          expect(rw.map((it) => [it.part?.id ?? null, it.fwd, it.bwd])).toEqual(
            ri.map((it) => [it.part?.id ?? null, it.bwd, it.fwd])
          );
          expect(ref.compose(rw, chan)).toEqual(ref.compose(ri, chan));
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });
});

// §6 item 19: quiet times (§5.4.6). The skip leaves out only empty stacks,
// so it changes nothing. `LETGO_N` scales the fuzzes.

const N = Number(process.env.LETGO_N ?? 300);

/** Runs `fn` with some of the skip and drop switches changed. */
function switched<T>(patch: Partial<typeof letGoSwitches>, fn: () => T): T {
  const saved = { ...letGoSwitches };
  Object.assign(letGoSwitches, patch);
  try {
    return fn();
  } finally {
    Object.assign(letGoSwitches, saved);
  }
}

const nextDown = (x: number) => -nextUp(-x);
const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
/** `x` moved by `k` ulps (up for k > 0), away from zero. */
function ulps(x: number, k: number): number {
  if (k === 0 || !Number.isFinite(x)) return x;
  if (Math.abs(x) < 1e-300) {
    for (let i = 0; i < Math.abs(k); i++) x = k > 0 ? nextUp(x) : nextDown(x);
    return x;
  }
  f64[0] = x;
  i64[0]! += BigInt(x > 0 ? k : -k);
  return f64[0];
}

const placements = (program: Program) =>
  program.core.entries.filter((e): e is Placement => e.kind === 'place');

const sampled = (program: Program, T: number) =>
  JSON.stringify(key(program.core.sampleChannels(T)));

/** Round 1's bound, for showing the fuzz catches it: no outward rounding. */
const INF_CTX: EvalContext = {
  sentinel: null,
  capture: () => {
    throw new Error('read a capture');
  },
  prune: true,
};
function legacyAfter(node: BNode, chan: Channel): number {
  if (!node.chans.has(chan)) return -Infinity;
  switch (node.kind) {
    case 'track': {
      const part = node.parts.find((p) => p.chan === chan);
      if (!part) return -Infinity;
      return part.fwd ? Infinity : node.e;
    }
    case 'marker':
    case 'hold':
      return -Infinity;
    case 'seq':
      return Math.max(
        ...node.children.map((c, i) =>
          c.chans.has(chan)
            ? node.offsets[i]! + legacyAfter(c, chan)
            : -Infinity
        )
      );
    case 'par':
      return Math.max(...node.children.map((c) => legacyAfter(c, chan)));
    case 'at':
      return node.offset + legacyAfter(node.child, chan);
    case 'speed':
      return legacyAfter(node.child, chan) / node.f;
    case 'repeat':
    case 'reverse':
    case 'warp':
      // The after-end state read at Infinity.
      if (node.d === Infinity) return Infinity;
      return stack(node, Infinity, chan, INF_CTX).length === 0
        ? node.d
        : Infinity;
  }
}
/** Round 1's effective quiet time: a margin of 2^-32 relative to q. */
function legacyQ(P: Placement, chan: Channel): number {
  let q = legacyAfter(P.root, chan);
  if (Number.isFinite(q)) q += Math.max(1, Math.abs(q)) * 2 ** -32;
  const Q = P.at + q;
  const c = P.control;
  if (c === null) return Q;
  if (c.kind === 'release') return Math.min(Q, c.at);
  if (c.kind === 'cancel') return c.at - P.at > q ? Q : Infinity;
  return q < Infinity ? Math.min(Q, c.at) : Infinity;
}

describe('quiet times: the skip changes nothing (§5.4.6, §6 item 19)', () => {
  test('wherever T > Q(P, c), the placement stack is empty: random programs with controls, near every boundary and the control', () => {
    const r = rng(20261115);
    let fired = 0;
    let checked = 0;
    for (let n = 0; n < N * 3; n++) {
      const seed = Math.floor(r() * 1e9);
      const { program, times } = genProgram(rng(seed), world());
      const ts = sampleTimes(r, program, times);
      for (const P of placements(program)) {
        const bs: number[] = [];
        boundaries(P.root, (t) => P.at + t, bs);
        if (P.control) bs.push(P.control.at);
        const all = new Set<number>(ts);
        for (const b of bs)
          for (const d of [0, -1e-9, 1e-9, -0.001, 0.001, 1, 1e6])
            if (Number.isFinite(b + d)) all.add(b + d);
        for (const T of all) {
          if (T < P.at) continue;
          for (const chan of P.chans) {
            checked++;
            if (!(T > effectiveQuiet(P, chan))) continue;
            fired++;
            const items = program.core.evaluator.placementItems(P, chan, T);
            if (items.length > 0)
              throw new Error(
                `seed ${seed}, T ${T}: the skip applies on a stack of ${items.length}`
              );
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50 * N);
    expect(fired).toBeGreaterThan(10 * N);
  }, 120_000);

  test('sampled with the skip, without it, without the index, and by the reference: equal, in shuffled order', () => {
    const r = rng(7311);
    let checked = 0;
    for (let n = 0; n < N * 2; n++) {
      const seed = Math.floor(r() * 1e9);
      const on = genProgram(rng(seed), world());
      const off = switched({ skip: false }, () =>
        genProgram(rng(seed), world())
      );
      const ref = new Reference(on.program.core);
      const ts = shuffle(r, sampleTimes(rng(seed + 1), on.program, on.times));
      for (const T of ts) {
        const a = sampled(on.program, T);
        const b = switched({ skip: false }, () => sampled(off.program, T));
        const c = switched({ index: false }, () => sampled(on.program, T));
        const d = JSON.stringify(key(ref.sample(T)));
        if (a !== b || a !== c || a !== d)
          throw new Error(
            `seed ${seed}, T ${T}: skip ${a}, no skip ${b}, no index ${c}, reference ${d}`
          );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20 * N);
  }, 120_000);

  test('frames written with the skip and without it, backward and shuffled, are equal', () => {
    const r = rng(99173);
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      for (const order of ['backward', 'shuffled'] as const) {
        const states = [true, false].map((skip) =>
          switched({ skip }, () => {
            const w = world();
            const { program, times } = genProgram(rng(seed), w);
            let ts = sampleTimes(rng(seed + 1), program, times).sort(
              (a, b) => a - b
            );
            if (order === 'backward') ts.reverse();
            else ts = shuffle(rng(seed + 2), ts);
            const s: Record<number, string> = {};
            for (const T of ts) {
              program.write(T);
              s[T] = snapshot([w.A, w.B]);
            }
            return s;
          })
        );
        expect(states[0]).toEqual(states[1]);
      }
    }
  }, 120_000);

  /**
   * One deep program at large magnitudes, checked at every boundary, at
   * `S + d` and `S + q` (both bounds'), and 1 to 4096 ulps either side.
   * `bound` is the effective quiet time under test.
   */
  function deepRun(
    seed: number,
    bound: (P: Placement, chan: Channel) => number
  ) {
    const r = rng(seed);
    const box = { x: 0 };
    const program = createProgram();
    try {
      const anim = genDeep(r, box, int(r, 1, 8));
      const S = pick(r, [0, 0, 1, 2 ** 20, 1e7, 2 ** 30, 3.7e6, 1e7 + 0.3]);
      program.place(anim, { at: S });
    } catch (e) {
      if (e instanceof Error && 'code' in e) return null;
      throw e;
    }
    const P = program.core.entries[0] as Placement;
    const chan = [...P.chans][0]!;
    const bs: number[] = [];
    boundaries(P.root, (t) => P.at + t, bs);
    bs.push(P.at + P.duration, uncontrolledQuiet(P, chan), legacyQ(P, chan));
    const ts: number[] = [];
    for (const b of bs) {
      if (!Number.isFinite(b)) continue;
      for (const k of [0, 1, 2, 3, 5, 8, 16, 64, 256, 4096])
        ts.push(ulps(b, k), ulps(b, -k));
    }
    const times = ts.filter((T) => T >= P.at && Number.isFinite(T));
    if (r() < 0.3 && times.length) {
      const x = pick(r, times);
      program[pick(r, ['cancel', 'finish', 'release'] as const)](
        program.core.entries[0] as never,
        { at: x }
      );
    }
    let wrong = 0;
    let fired = 0;
    for (const T of times) {
      if (!(T > bound(P, chan))) continue;
      fired++;
      if (program.core.evaluator.placementItems(P, chan, T).length) wrong++;
    }
    return { program, times, wrong, fired, checks: times.length };
  }

  test('large magnitudes: deep trees, cancelling offsets, squeezing warps, odd speeds, at large S: the skip implies an empty stack, and samples equal the reference', () => {
    let fired = 0;
    let checks = 0;
    for (let n = 0; n < N * 2; n++) {
      const res = deepRun(5000 + n, effectiveQuiet);
      if (!res) continue;
      if (res.wrong)
        throw new Error(`seed ${5000 + n}: the skip applies on a stack`);
      fired += res.fired;
      checks += res.checks;
      const ref = new Reference(res.program.core);
      for (let i = 0; i < res.times.length; i += 3) {
        const T = res.times[i]!;
        const a = sampled(res.program, T);
        const b = switched({ skip: false }, () => sampled(res.program, T));
        const c = JSON.stringify(key(ref.sample(T)));
        if (a !== b || a !== c)
          throw new Error(
            `seed ${5000 + n}, T ${T}: skip ${a}, no skip ${b}, reference ${c}`
          );
      }
    }
    expect(checks).toBeGreaterThan(50 * N);
    expect(fired).toBeGreaterThan(10 * N);
  }, 120_000);

  test("the same fuzz catches round 1's bound (2^-32 relative, the after-end state at Infinity)", () => {
    let wrong = 0;
    for (let n = 0; n < N * 2; n++) {
      const res = deepRun(5000 + n, legacyQ);
      if (res?.wrong) wrong++;
    }
    expect(wrong).toBeGreaterThan(0);
  }, 120_000);

  for (const c of DIRECTED) {
    test(`directed: ${c.name}: the stack shows at T, the skip does not apply, and the sample equals the one without it and the reference`, () => {
      const { program, P, chan } = placedAt(c.make);
      expect(program.core.evaluator.placementItems(P, chan, c.T)).toHaveLength(
        1
      );
      expect(effectiveQuiet(P, chan)).toBeGreaterThanOrEqual(c.T);
      const on = sampled(program, c.T);
      expect(on).not.toContain('baseline');
      expect(switched({ skip: false }, () => sampled(program, c.T))).toBe(on);
      expect(JSON.stringify(key(new Reference(program.core).sample(c.T)))).toBe(
        on
      );
      // Round 1's bound skipped it.
      expect(c.T > legacyQ(P, chan)).toBe(c.legacySkips);
    });
  }

  test('a cancel at the double right after S + q keeps Q = S + q, for random S and durations', () => {
    const r = rng(2411);
    let roundOneWrong = 0;
    for (let n = 0; n < 4000; n++) {
      const S = r() * 10 ** (r() * 7 - 2);
      const d = r() * 10 ** (r() * 8);
      const { program, h, P, chan } = placedAt((b) => lg(b, d), S);
      const Q = uncontrolledQuiet(P, chan);
      const x = nextUp(Q);
      program.cancel(h, { at: x });
      expect(effectiveQuiet(P, chan)).toBe(Q);
      expect(
        program.core.evaluator.placementItems(P, chan, nextUp(x))
      ).toHaveLength(0);
      // Round 1: Q = fl(S + q), and a cancel at x counted as after it when
      // x - S > q, which rounds: at nextUp(Q) it can say before.
      let q1 = legacyAfter(P.root, chan);
      q1 += Math.max(1, Math.abs(q1)) * 2 ** -32;
      if (!(nextUp(S + q1) - S > q1)) roundOneWrong++;
    }
    expect(roundOneWrong).toBeGreaterThan(0);
  });

  /**
   * A long program of placements that mostly let go, with controls and a
   * rare reset: the scoreboard's shape, small. Now and then the draw of a
   * `place()` places a later one first, so a list does not rise in time.
   */
  function longProgram(seed: number) {
    const rr = rng(seed);
    const w = world();
    let inDraw: (() => void) | undefined;
    const program = createProgram({
      draw() {
        const fn = inDraw;
        inDraw = undefined;
        fn?.();
      },
    });
    const placed: Placed[] = [];
    let t = 0;
    const count = int(rr, 40, 200);
    for (let i = 0; i < count; i++) {
      t += pick(rr, [0, 5, 20, 60, 300]);
      try {
        const roll = rr();
        if (roll < 0.75 || placed.length === 0) {
          const tg = pick(rr, [w.A, w.B]);
          const prop = pick(rr, ['x', 'y']);
          const v = () => int(rr, -100, 100);
          const o = {
            duration: pick(rr, [0, 20, 60]),
            delay: pick(rr, [0, 30]),
          };
          const a = pick(rr, ['none', 'back', 'add', 'gen'] as const);
          const anim =
            a === 'none'
              ? to(tg, { [prop]: v(), ...o, fill: 'none' })
              : a === 'back'
                ? fromTo(
                    tg,
                    { [prop]: v() },
                    { [prop]: v(), ...o, fill: 'backwards' }
                  )
                : a === 'add'
                  ? to(tg, { [prop]: v(), compose: 'add', ...o, fill: 'none' })
                  : rr() < 0.15
                    ? genAnim(rr, w, 1)
                    : to(tg, { [prop]: v(), ...o, fill: 'none' });
          if (rr() < 0.03) {
            const later = to(tg, { [prop]: v(), ...o, fill: 'none' });
            const at = t + pick(rr, [5, 60, 400]);
            inDraw = () => placed.push(program.place(later, { at }));
          }
          placed.push(program.place(anim, { at: t }));
        } else if (roll < 0.995)
          program[pick(rr, ['finish', 'cancel', 'release'] as const)](
            pick(rr, placed),
            { at: t }
          );
        else program.reset({ at: t });
      } catch (e) {
        if (!(e instanceof Error && 'code' in e)) throw e;
      }
    }
    return { program, end: t };
  }

  /**
   * The blocks the walk steps over at T, by the same rule: from the top of
   * each channel's list, a block of 32 whose latest is before T, down to
   * the first `replace`.
   */
  function blockSteps(program: Program, T: number): number {
    const core = program.core;
    const period = core.periodAt(T);
    if (!period) return 0;
    let steps = 0;
    for (const [chan, list] of period.byChan) {
      const qi = period.quiet.get(chan);
      if (!qi) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        if ((i & 31) === 31 && qi.max[i >> 5]! < T) {
          steps++;
          i -= 31;
          continue;
        }
        const P = list[i]!;
        if (P.at > T || qi.q[i]! < T) continue;
        const items = core.evaluator.placementItems(P, chan, T);
        if (items.some((it) => it.compose === 'replace')) break;
      }
    }
    return steps;
  }

  test('the index: long programs sampled with it, without it, without the skip and by the reference are equal, and whole blocks are stepped over', () => {
    const r = rng(424242);
    const programs = Math.max(20, Math.floor(N / 5));
    let steps = 0;
    for (let n = 0; n < programs; n++) {
      const seed = Math.floor(r() * 1e9);
      const on = longProgram(seed);
      const off = switched({ skip: false }, () => longProgram(seed));
      const ref = new Reference(on.program.core);
      const ts: number[] = [];
      for (let k = 0; k < 40; k++) ts.push(r() * (on.end + 400));
      for (const e of on.program.core.entries)
        if (e.kind !== 'reset')
          for (const d of [0, 0.001, -0.001]) ts.push(e.at + d);
      for (const T of shuffle(
        r,
        ts.filter((x) => x >= 0)
      )) {
        const a = sampled(on.program, T);
        steps += blockSteps(on.program, T);
        const b = switched({ index: false }, () => sampled(on.program, T));
        const c = switched({ skip: false }, () => sampled(off.program, T));
        const d = JSON.stringify(key(ref.sample(T)));
        if (a !== b || a !== c || a !== d)
          throw new Error(
            `seed ${seed}, T ${T}: index ${a}, no index ${b}, no skip ${c}, reference ${d}`
          );
      }
    }
    // About 28 a program at the default size and about 9 at LETGO_N=1500:
    // ask for 2.
    expect(steps).toBeGreaterThan(2 * programs);
  }, 120_000);

  test('the walk does not step over a block whose latest effective quiet time equals T', () => {
    // 32 tweens at 0 that let go, of 1 to 32 ms: at S = 0 the quiet times
    // are exact, so the block's latest is 32, where the last still shows.
    const box = { x: 0 };
    const program = createProgram();
    for (let k = 1; k <= 32; k++) program.place(lg(box, k), { at: 0 });
    const on = sampled(program, 32);
    expect(on).not.toContain('baseline');
    expect(switched({ index: false }, () => sampled(program, 32))).toBe(on);
    expect(JSON.stringify(key(new Reference(program.core).sample(32)))).toBe(
      on
    );
  });

  test('the walk steps over a block by its latest effective quiet time', () => {
    const box = { x: 0 };
    const program = createProgram();
    // 64 placements on one channel that fill forwards: none is ever quiet.
    for (let i = 0; i < 64; i++)
      program.place(
        fromTo(box, { x: i }, { x: i + 1, duration: 10, ease: 'linear' }),
        { at: i }
      );
    expect(sampled(program, 1000)).toContain('64');
    const period = program.core.period;
    const qi = [...period.quiet.values()][0]!;
    expect(qi.q).toHaveLength(64);
    expect(qi.max).toEqual([Infinity, Infinity]);
    // Tampered with, the top block reads as quiet, and the walk steps over
    // all 32 of its placements unbuilt; with the index off it does not.
    qi.max[1] = -Infinity;
    expect(sampled(program, 1000)).toContain('32');
    expect(switched({ index: false }, () => sampled(program, 1000))).toContain(
      '64'
    );
  });

  /** Every entry and block of every index equals the quiet times afresh. */
  function checkIndex(program: Program) {
    for (const period of program.core.periods)
      for (const [chan, list] of period.byChan) {
        const qi = period.quiet.get(chan);
        if (!qi) continue;
        expect(qi.q.length).toBeLessThanOrEqual(list.length);
        qi.q.forEach((Q, i) => expect(Q).toBe(effectiveQuiet(list[i]!, chan)));
        qi.max.forEach((m, b) =>
          expect(m).toBe(Math.max(...qi.q.slice(b * 32, b * 32 + 32)))
        );
      }
  }

  test('the index after a control: one entry and its block are updated, and every entry equals the quiet times afresh, for each kind on a list of 300', () => {
    const box = { x: 0 };
    const program = createProgram();
    const hs: Placed[] = [];
    for (let i = 0; i < 300; i++)
      hs.push(program.place(lg(box, 7000), { at: i * 20 }));
    program.sample(6000); // builds the index
    const qi = [...program.core.period.quiet.values()][0]!;
    expect(qi.q).toHaveLength(300);
    for (let i = 0; i < 300; i += 7) {
      const kind = (['cancel', 'release', 'finish'] as const)[(i / 7) % 3]!;
      const q = [...qi.q];
      const max = [...qi.max];
      program[kind](hs[i]!, { at: 6005 + i });
      // Only entry i and block i >> 5 may change.
      qi.q.forEach((Q, j) => j === i || expect(Q).toBe(q[j]));
      qi.max.forEach((m, b) => b === i >> 5 || expect(m).toBe(max[b]));
      expect(qi.q).toHaveLength(300);
    }
    checkIndex(program);
    const ts = [6000, 6005, 6006, 7000, 9000, 12000, 12980, 13000, 20000];
    const off = switched({ skip: false }, () =>
      ts.map((T) => sampled(program, T))
    );
    expect(ts.map((T) => sampled(program, T))).toEqual(off);
    expect(
      switched({ index: false }, () => ts.map((T) => sampled(program, T)))
    ).toEqual(off);
  });

  test('a truncate that removes a control on a placement of an earlier period puts its entry back', () => {
    const box = { x: 0 };
    const program = createProgram();
    const hs: Placed[] = [];
    for (let i = 0; i < 70; i++)
      hs.push(program.place(lg(box, 10), { at: i * 20 }));
    const r = program.reset({ at: 1500 });
    program.sample(1400); // builds the first period's index
    const P = program.core.entries[3] as Placement;
    const chan = [...P.chans][0]!;
    const qi = program.core.periods[0]!.quiet.get(chan)!;
    const before = qi.q[3];
    program.cancel(hs[3]!, { at: 1600 });
    checkIndex(program);
    expect(qi.q[3]).toBe(before); // a cancel after S + q leaves it
    program.release(hs[4]!, { at: 1600 }); // ... a release after it too
    program.finish(hs[5]!, { at: 1600 });
    checkIndex(program);
    program.truncate(r);
    expect(P.control).toBe(null);
    checkIndex(program);
    // A cancel that does change the entry, removed the same way.
    const program2 = createProgram();
    const h2: Placed[] = [];
    for (let i = 0; i < 40; i++)
      h2.push(
        program2.place(
          fromTo(box, { x: 0 }, { x: 1, duration: 5000, fill: 'none' }),
          { at: i }
        )
      );
    const r2 = program2.reset({ at: 100 });
    program2.sample(50);
    program2.cancel(h2[7]!, { at: 200 }); // before S + q: kept for good
    const qi2 = program2.core.periods[0]!.quiet.values().next().value!;
    expect(qi2.q[7]).toBe(Infinity);
    expect(qi2.max[0]).toBe(Infinity);
    program2.truncate(r2);
    const P7 = program2.core.entries[7] as Placement;
    expect(qi2.q[7]).toBe(uncontrolledQuiet(P7, [...P7.chans][0]!));
    expect(qi2.q[7]).toBeCloseTo(5007, 9);
    checkIndex(program2);
  });

  test('a matrix of node kinds, fills, controls and times: wherever T > Q(P, c) the stack is empty under the control, with the index built before it, and samples equal the skip off', () => {
    const fills = ['none', 'backwards', 'both', 'auto', 'forwards'] as const;
    let samples = 0;
    let invariants = 0;
    const wraps: Record<string, (a: Animation) => Animation> = {
      track: (a) => a,
      seq: (a) => seq(hold(7), a, hold(30)),
      par: (a) => par(a, at(10, a)),
      at: (a) => at(20, a),
      clip: (a) => at(-12, a),
      delay: (a) => delay(a, 17),
      speed: (a) => speed(a, 1.3),
      repeat: (a) => repeat(a, { iterations: 2.5, yoyo: true, gap: 11 }),
      repeatWhole: (a) => repeat(a, { iterations: 2, yoyo: true, gap: 11 }),
      reverse: (a) => reverse(a),
      warp: (a) => warp(a, 333, 'inQuad'),
      loop: (a) => loop(a, { yoyo: true, gap: 11 }),
      nested: (a) =>
        at(
          -15,
          speed(
            reverse(repeat(a, { iterations: 2.5, yoyo: true, gap: 3 })),
            0.7
          )
        ),
      timeline: (a) => timeline().add(a, 3).add(a, 60),
      // A start cut in a reversed yoyo copy: a forward fill shows before
      // the cut as a backward one, and the outer reverse reads that.
      reverseCut: (a) =>
        reverse(at(-150, repeat(a, { iterations: 2, yoyo: true }))),
    };
    for (const [kind, wrap] of Object.entries(wraps))
      for (const fill of fills)
        for (const ctl of ['none', 'release', 'cancel', 'finish'] as const)
          for (const x of [0, 7, 19, 100, 101, 300, 1000]) {
            const box = { x: 0 };
            const p = createProgram();
            const h = p.place(
              wrap(
                fromTo(
                  box,
                  { x: 2 },
                  { x: 100, duration: 100, ease: 'linear', fill }
                )
              ),
              { at: 0 }
            );
            p.sample(2000); // builds the index before the control
            if (ctl !== 'none') p[ctl](h, { at: x });
            const P = p.core.entries[0] as Placement;
            const c = [...P.chans][0]!;
            const Q = effectiveQuiet(P, c);
            const ref = new Reference(p.core);
            const times = [
              0,
              7,
              12,
              19,
              99,
              100,
              101,
              200,
              300,
              333,
              400,
              1000,
              2000,
              x,
              x + 1e-9,
              x - 1e-9,
            ];
            if (Number.isFinite(Q))
              times.push(
                Q,
                Q + 1e-9,
                Q - 1e-9,
                Q + 1,
                Q + 1000,
                nextUp(Q),
                nextDown(Q)
              );
            for (const T of times.filter((t) => t >= 0)) {
              if (T > Q) {
                expect(p.core.evaluator.placementItems(P, c, T)).toHaveLength(
                  0
                );
                invariants++;
              }
              const on = sampled(p, T);
              const off = switched({ skip: false }, () => sampled(p, T));
              const want = JSON.stringify(key(ref.sample(T)));
              if (on !== off || on !== want)
                throw new Error(`${kind} ${fill} ${ctl}@${x} T=${T}`);
              samples++;
            }
          }
    expect(samples).toBeGreaterThan(35000);
    expect(invariants).toBeGreaterThan(5000);
  });
});
