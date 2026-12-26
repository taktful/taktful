import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import type { MorphOptions } from '../src/path.ts';
import { formatPathData, type PathValue } from '../src/values.ts';
import {
  CORPUS,
  heldAt,
  opusShape,
  pairOf,
  regionShape,
  rng,
} from './support/morph-helpers.ts';
import { chains, withExtra } from './support/morph-chains.ts';
import { names, SH } from './support/morph-shapes.ts';
import fixture from './support/morph-prototype.json' with { type: 'json' };

// The cross-check against the design's prototype (prototype/README.md): every plan, with its rows of
// `match`, and the frames at eight eased progresses, overshoot included, hash as
// the prototype's do. The cases are P-M2b's 72 pairs under each rule and keep,
// the regions fuzz, Opus's fuzz, every pair of the matching's shapes, each
// again from and to its value at ½, and the chains of captures past an end.
// Rows are compared digit by digit; frames at 6 decimals, the prototype's
// rounding, whatever the writer's default precision.

const PS: readonly number[] = fixture.progresses;
const OPTS: readonly MorphOptions[] = [
  {},
  { fillRule: 'evenodd' },
  { fillRule: 'none' },
  { orient: 'keep' },
];

type Pairing = ReturnType<typeof pairOf>['pg'];

const text = (pg: Pairing): string =>
  JSON.stringify({
    plan: pg.plan,
    frames: PS.map((p) => formatPathData(heldAt(pg, p).subpaths, 6)),
  });
const hash = (l: readonly string[]): string =>
  createHash('sha1').update(l.join('\n')).digest('hex').slice(0, 16);
const sha = (a: string, b: string, o: MorphOptions): string =>
  hash([text(pairOf(a, b, o).pg)]);

test("P-M2b's corpus under each rule and keep matches the prototype", () => {
  const shapes = Object.keys(CORPUS);
  const got: string[] = [];
  for (const o of OPTS)
    for (const a of shapes)
      for (const b of shapes)
        if (a !== b) got.push(sha(CORPUS[a]!, CORPUS[b]!, o));
  expect(got).toEqual(fixture.corpus);
});

test('the regions fuzz and Opus’s fuzz match the prototype', () => {
  const rr = rng(2024);
  const regions: string[] = [];
  for (let i = 0; i < 100; i++) {
    const a = regionShape(rr);
    const b = regionShape(rr);
    regions.push(sha(a, b, {}), sha(a, b, { fillRule: 'evenodd' }));
  }
  expect(regions).toEqual(fixture.regions);
  const ro = rng(9);
  const opus: string[] = [];
  for (let i = 0; i < 200; i++) {
    const a = opusShape(ro);
    const b = opusShape(ro);
    opus.push(sha(a, b, {}));
  }
  expect(opus).toEqual(fixture.opus);
});

test('every pair of the shapes, and each from and to its value at ½, matches the prototype', () => {
  // One hash per first shape, so that a failure names it.
  for (const a of names) {
    const plain: string[] = [];
    const from: string[] = [];
    const to: string[] = [];
    for (const b of names) {
      if (a === b) continue;
      const { pg } = pairOf(SH[a]!, SH[b]!);
      plain.push(text(pg));
      const v = heldAt(pg, 0.5);
      const c = SH[names[(names.indexOf(b) + 7) % names.length]!]!;
      from.push(text(pairOf(v, c).pg));
      to.push(text(pairOf(c, v).pg));
    }
    expect([a, hash(plain), hash(from), hash(to)]).toEqual([
      a,
      (fixture.shapes as Record<string, string>)[a],
      (fixture.heldFrom as Record<string, string>)[a],
      (fixture.heldTo as Record<string, string>)[a],
    ]);
  }
}, 60_000);

test.each(chains)('$name: every plan matches the prototype', (c) => {
  let v: PathValue | string = c.first;
  const got: string[] = [];
  const steps = withExtra(c);
  // The last step is refused (morph-held.test.ts).
  for (const [target, at] of steps.slice(0, -1)) {
    const { pg } = pairOf(v, target);
    got.push(text(pg));
    v = heldAt(pg, at);
  }
  expect(hash(got)).toBe((fixture.chains as Record<string, string>)[c.name]);
});
