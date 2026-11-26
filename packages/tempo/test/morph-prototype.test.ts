import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import type { MorphOptions } from '../src/path.ts';
import {
  CORPUS,
  frameAt,
  opusShape,
  pairOf,
  regionShape,
  rng,
} from './support/morph-helpers.ts';
import fixture from './support/morph-prototype.json' with { type: 'json' };

// The cross-check against the design prototype (MORPH.md §7): on P-M2b's
// 72-pair corpus under each rule and keep, the regions fuzz and Opus's fuzz,
// every plan and the frames at eight eased progresses, overshoot included,
// hash as the prototype's do. The fixture was written from
// /tmp/morph-design/morph.mjs; frames are compared to the writer's rounding.

const PS: readonly number[] = fixture.progresses;
const OPTS: readonly MorphOptions[] = [
  {},
  { fillRule: 'evenodd' },
  { fillRule: 'none' },
  { orient: 'keep' },
];

function sha(a: string, b: string, o: MorphOptions): string {
  const { pg } = pairOf(a, b, o);
  return createHash('sha1')
    .update(
      JSON.stringify({ plan: pg.plan, frames: PS.map((p) => frameAt(pg, p)) })
    )
    .digest('hex')
    .slice(0, 16);
}

test("P-M2b's corpus under each rule and keep matches the prototype", () => {
  const names = Object.keys(CORPUS);
  const got: string[] = [];
  for (const o of OPTS)
    for (const a of names)
      for (const b of names)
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
