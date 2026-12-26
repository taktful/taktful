// @ts-nocheck
// Writes ../support/morph-prototype.json, or with --check compares it. README.md.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { chains, withExtra } from '../support/morph-chains.ts';
import {
  CORPUS,
  opusShape,
  regionShape,
  rng,
} from '../support/morph-helpers.ts';
import { names, SH } from '../support/morph-shapes.ts';
import { BASE, load } from './base.mts';
import { design, M } from './match.mts';

const { formatPathData } = await load('values.ts');
const progresses = [-0.37, 1e-9, 0.25, 0.5, 0.75, 0.999, 1.1, 1.37];
const OPTS = [
  {},
  { fillRule: 'evenodd' },
  { fillRule: 'none' },
  { orient: 'keep' },
];

const pair = (a, b, o = {}) =>
  design(a, b, o, { from: typeof a !== 'string', to: typeof b !== 'string' });
const held = (d, p) => ({
  type: 'path',
  css: null,
  subpaths: M.heldAt({ ...d.pg, pairs: d.pairs }, p),
});
const text = (d) => {
  const { orient, fillRule, order, reverse, host, segments, closed } =
    d.pg.plan;
  return JSON.stringify({
    plan: {
      orient,
      fillRule,
      order,
      reverse,
      match: d.match,
      host,
      segments,
      closed,
    },
    frames: progresses.map((p) => formatPathData(held(d, p).subpaths, 6)),
  });
};
const hash = (l) =>
  createHash('sha1').update(l.join('\n')).digest('hex').slice(0, 16);
const one = (a, b, o) => hash([text(pair(a, b, o))]);

const corpus = [];
for (const o of OPTS)
  for (const a of Object.keys(CORPUS))
    for (const b of Object.keys(CORPUS))
      if (a !== b) corpus.push(one(CORPUS[a], CORPUS[b], o));

const regions = [];
const rr = rng(2024);
for (let i = 0; i < 100; i++) {
  const a = regionShape(rr);
  const b = regionShape(rr);
  regions.push(one(a, b), one(a, b, { fillRule: 'evenodd' }));
}
const opus = [];
const ro = rng(9);
for (let i = 0; i < 200; i++) {
  const a = opusShape(ro);
  opus.push(one(a, opusShape(ro)));
}

const shapes = {};
const heldFrom = {};
const heldTo = {};
for (const a of names) {
  const plain = [];
  const from = [];
  const to = [];
  for (const b of names) {
    if (a === b) continue;
    const d = pair(SH[a], SH[b]);
    plain.push(text(d));
    const v = held(d, 0.5);
    const c = SH[names[(names.indexOf(b) + 7) % names.length]];
    from.push(text(pair(v, c)));
    to.push(text(pair(c, v)));
  }
  shapes[a] = hash(plain);
  heldFrom[a] = hash(from);
  heldTo[a] = hash(to);
}

const long = {};
for (const c of chains) {
  let v = c.first;
  const got = [];
  // The last step is refused (morph-held.test.ts).
  for (const [target, at] of withExtra(c).slice(0, -1)) {
    const d = pair(v, target);
    got.push(text(d));
    v = held(d, at);
  }
  long[c.name] = hash(got);
}

const made = {
  source: `the design's prototype of the matching, test/prototype/match.mts, on the tempo sources at ${BASE}`,
  progresses,
  corpus,
  regions,
  opus,
  shapes,
  heldFrom,
  heldTo,
  chains: long,
};
const file = new URL('../support/morph-prototype.json', import.meta.url);
if (process.argv.includes('--check')) {
  const same = isDeepStrictEqual(made, JSON.parse(readFileSync(file, 'utf8')));
  console.log(same ? 'the fixture is the same' : 'the fixture differs');
  process.exitCode = same ? 0 : 1;
} else writeFileSync(file, JSON.stringify(made));
