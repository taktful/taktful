import { GraphicData, PayloadChecker } from '@taktful/core';
import { check, createDefault, type JsonSchema } from '@taktful/core/check';
import { describe, expect, it } from 'vitest';
import {
  problemsOf,
  problemText,
  wholeOf,
} from '../../src/harness/form/problems.ts';
import type { ObjectSchema } from '../../src/harness/form/schema.ts';

type Data = Record<string, unknown>;

const object = (
  properties: Record<string, JsonSchema>,
  rest: JsonSchema = {}
): JsonSchema => ({ type: 'object', properties, ...rest });

/** The problems of a draft as [path, message]. */
const problems = (
  schema: JsonSchema,
  draft: Data,
  kind: 'data' | 'payload' = 'data',
  start?: Data
) =>
  problemsOf(schema as ObjectSchema, draft, { kind, start }).map(
    ({ path, message }) => [path.join('/'), message]
  );

describe('problemsOf', () => {
  it('has every problem, each at its path', () => {
    const player = object(
      {
        name: { type: 'string', minLength: 1 },
        goals: { type: 'integer', minimum: 0 },
      },
      { required: ['name'] }
    );
    const schema = object({
      title: { type: 'string', maxLength: 3 },
      players: { type: 'array', maxItems: 2, items: player },
      coach: object({ name: { type: 'string' }, from: player }),
    });
    expect(
      problems(schema, {
        title: 'long',
        players: [{ name: '', goals: -1 }, { goals: 1.5 }, { name: 'c' }],
        coach: { name: 1, from: { name: 'd', goals: 'x' } },
      })
    ).toEqual([
      ['title', 'must be at most 3 characters'],
      ['players', 'must have at most 2 items'],
      ['players/0/name', 'must be at least 1 characters'],
      ['players/0/goals', 'must be >= 0'],
      ['players/1/goals', 'must be integer'],
      ['players/1/name', 'is required'],
      ['coach/name', 'must be string'],
      ['coach/from/goals', 'must be integer'],
    ]);
  });

  it('has what a container breaks apart from what is in it, and stops at one of the wrong shape', () => {
    const box = object(
      { a: { type: 'number' }, b: { type: 'number' } },
      {
        required: ['a', 'gone'],
        minProperties: 1,
        dependentRequired: { b: ['c'] },
        anyOf: [{ required: ['a'] }, { required: ['c'] }],
      }
    );
    const schema = object({ box, list: { type: 'array', items: box } });
    expect(problems(schema, { box: { b: 'x', gone: 1 } })).toEqual([
      ['box', 'needs a or c'],
      ['box/b', 'must be number'],
      ['box/a', 'is required'],
    ]);
    // Declared nowhere, it has no place of its own.
    expect(problems(schema, { box: { a: 1 } })).toEqual([
      ['box', 'gone is required'],
    ]);
    expect(problems(schema, { box: [{ b: 'x' }], list: { a: 'x' } })).toEqual([
      ['box', 'must be object'],
      ['list', 'must be array'],
    ]);
  });

  it('has each bad extra key once, at its path, and forbidden ones where they are', () => {
    const schema = object({
      typed: object(
        { a: { type: 'number' } },
        { additionalProperties: { type: 'number' } }
      ),
      closed: object(
        { a: { type: 'number' } },
        { additionalProperties: false }
      ),
      empty: { type: 'object', additionalProperties: false },
      open: object({ a: { type: 'number' } }, { additionalProperties: true }),
    });
    expect(
      problems(schema, {
        typed: { a: 'x', b: 'y', c: 1, d: null },
        closed: { a: 'x', b: 1, c: 1 },
        empty: { b: 1 },
        open: { b: 'y' },
      })
    ).toEqual([
      ['typed/a', 'must be number'],
      ['typed/b', 'must be number'],
      ['typed/d', 'must be number'],
      // One reason per container.
      ['closed', 'b is not allowed'],
      ['closed/a', 'must be number'],
      ['empty', 'b is not allowed'],
    ]);
  });

  it('checks data as an update does: resets, conversions, defaults, unknown keys, and no field missed', () => {
    const schema = object(
      {
        count: { type: 'number' },
        box: object(
          {
            size: { type: 'number' },
            inner: object({ on: { type: 'boolean', default: true } }),
            label: { type: 'string' },
          },
          { required: ['size', 'inner', 'label'] }
        ),
        any: { type: ['string', 'null'], minLength: 2 },
      },
      {
        required: ['count', 'box'],
        default: { box: { size: 3 } },
      }
    );
    expect(problems(schema, {})).toEqual([]);
    expect(problems(schema, { count: null, any: null, v_x: 1 })).toEqual([]);
    expect(problems(schema, { count: '5', box: { label: '' } })).toEqual([]);
    expect(problems(schema, { box: {}, zz: 1, any: 'a' })).toEqual([
      ['box/label', 'is required'],
      ['zz', 'unknown, ignored'],
      ['any', 'must be at least 2 characters'],
    ]);
  });

  it('checks a payload with its defaults', () => {
    const schema = object(
      { team: { type: 'string', minLength: 1 }, times: { type: 'number' } },
      { required: ['team', 'times'], maxProperties: 2 }
    );
    expect(problems(schema, { times: null }, 'payload')).toEqual([
      ['team', 'must be at least 1 characters (the default is the cause)'],
      ['times', 'must be number'],
    ]);
    const without = { ...schema, default: { times: 1 } };
    expect(problems(without, { team: 'a' }, 'payload')).toEqual([]);
  });

  it('takes what is undefined as left out, as core does', () => {
    const either = { anyOf: [{ type: 'string' }, { type: 'number' }] };
    const schema = object(
      { either, count: { type: 'number' }, box: object({ either }) },
      { required: ['either', 'count'] }
    );
    schema.properties!.box!.required = ['either'];
    const start = createDefault(schema) as Data;
    expect(Object.keys(start)).toEqual(['either', 'count']);
    expect(problems(schema, start)).toEqual([]);
    expect(problems(schema, { either: undefined, count: undefined })).toEqual(
      []
    );
    expect(problems(schema, { box: { either: undefined } })).toEqual([
      ['box/either', 'is required'],
    ]);
    // The payload keeps the 0 made up for it.
    const { either: _, ...properties } = schema.properties!;
    const payload = object(properties, { required: ['count'] });
    expect(problems(payload, { count: undefined }, 'payload')).toEqual([]);
    // Nothing is made up for a field without a type.
    expect(problems(schema, start, 'payload')).toEqual([
      ['either', 'is required'],
    ]);
  });

  it('says when a default breaks its own schema, not when an edit does', () => {
    const cause = '(the default is the cause)';
    const schema = object(
      {
        title: { type: 'string', minLength: 1 },
        list: { type: 'array', minItems: 1, items: { type: 'string' } },
        box: object({ n: { type: 'number', default: -1, minimum: 0 } }),
      },
      { required: ['title', 'list'] }
    );
    const start = { title: '', list: [] };
    expect(
      problems(schema, { title: '', list: [], box: {} }, 'data', start)
    ).toEqual([
      ['title', `must be at least 1 characters ${cause}`],
      ['list', `must have at least 1 items ${cause}`],
      ['box/n', `must be >= 0 ${cause}`],
    ]);
    // Cleared by the user: no default gave it.
    const filled = { title: 'a', list: ['a'] };
    expect(problems(schema, start, 'data', filled)).toEqual([
      ['title', 'must be at least 1 characters'],
      ['list', 'must have at least 1 items'],
    ]);
    expect(problems(schema, { title: '' }, 'payload', filled)).toEqual([
      ['title', 'must be at least 1 characters'],
      // Left out, so filled in.
      ['list', `must have at least 1 items ${cause}`],
    ]);
    // Begun with, but not made up.
    const stored = { title: 1 };
    expect(problems(schema, stored, 'data', stored)).toEqual([
      ['title', 'must be string'],
    ]);
    expect(problems(schema, { title: 1, list: [1], box: { n: -2 } })).toEqual([
      ['title', 'must be string'],
      ['list/0', 'must be string'],
      ['box/n', 'must be >= 0'],
    ]);
  });

  it('knows a declared default at its place: of the data, an object around it, a list item, or its own', () => {
    const cause = 'must be >= 0 (the default is the cause)';
    const low = (rest: JsonSchema = {}): JsonSchema => ({
      type: 'number',
      minimum: 0,
      ...rest,
    });
    const inner = object({ a: low(), b: low() }, { default: { a: -2, b: -2 } });
    const schema = object(
      {
        root: low(),
        own: low({ default: -1 }),
        box: object({ inner }),
        list: { type: 'array', items: object({ n: low({ default: -1 }) }) },
      },
      { default: { root: -1, box: { inner: { a: -1 } } } }
    );
    const draft = {
      root: -1,
      own: -1,
      box: { inner: { a: -1, b: -2 } },
      list: [{ n: -1 }, { n: -2 }],
    };
    expect(problems(schema, draft)).toEqual([
      ['root', cause],
      ['own', cause],
      ['box/inner/a', cause],
      ['box/inner/b', cause],
      ['list/0/n', cause],
      ['list/1/n', 'must be >= 0'],
    ]);
    // The outermost default is the one filled in.
    expect(problems(schema, { box: { inner: { a: -2 } } })[0]).toEqual([
      'box/inner/a',
      'must be >= 0',
    ]);
  });

  it('has fields with the names of what every object has', () => {
    const schema = object({
      constructor: { type: 'number' },
      ['__proto__']: { type: 'number' },
      box: object({ a: { type: 'number' } }, { required: ['toString'] }),
    } as Record<string, JsonSchema>);
    const draft = JSON.parse(
      '{"constructor":"x","__proto__":"y","hasOwnProperty":1,"box":{}}'
    ) as Data;
    Object.defineProperty(schema.properties, '__proto__', {
      value: { type: 'number' },
      enumerable: true,
    });
    expect(problems(schema, draft)).toEqual([
      ['constructor', 'must be number'],
      ['__proto__', 'must be number'],
      ['hasOwnProperty', 'unknown, ignored'],
      ['box', 'toString is required'],
    ]);
  });

  it('does not change what it is given', () => {
    const draft = { box: { n: '5' }, list: ['1'] };
    const schema = object({
      box: object({ n: { type: 'number' }, m: { type: 'number', default: 1 } }),
      list: { type: 'array', items: { type: 'number' } },
    });
    for (const kind of ['data', 'payload'] as const) {
      expect(problems(schema, draft, kind)).toEqual([]);
    }
    expect(draft).toEqual({ box: { n: '5' }, list: ['1'] });
  });
});

describe('problemText', () => {
  it('has the path as core writes it, from the field it is shown at', () => {
    const problem = { path: ['players', 1, 'goals'], message: 'must be >= 0' };
    expect(problemText(problem)).toBe('players[1].goals must be >= 0');
    expect(problemText(problem, ['players'])).toBe('[1].goals must be >= 0');
    expect(problemText(problem, problem.path)).toBe('must be >= 0');
  });
});

describe('wholeOf', () => {
  const n = { type: 'number' };
  const pair = object({ x: n, y: n }, { dependentRequired: { y: ['x'] } });
  const one = object({ x: n, y: n }, { maxProperties: 1 });
  const whole = (
    schema: JsonSchema,
    send: Data,
    options: Partial<Parameters<typeof wholeOf>[2]> = {}
  ) =>
    wholeOf(schema as ObjectSchema, send, {
      kind: 'data',
      mode: 'realtime',
      ...options,
    });

  it('is the update merged in what the graphic holds', () => {
    expect(whole(pair, { y: 2 }, { held: {} })).toEqual({
      refused: true,
      message: 'x is required with y',
    });
    expect(whole(pair, { y: 2 }, { held: { x: 1 } }).refused).toBe(false);
    expect(whole(pair, { x: null }, { held: { x: 1, y: 2 } }).refused).toBe(
      true
    );
    // A field it refuses is not in it.
    expect(whole(one, { x: 'bad', y: 2 }, { held: {} }).refused).toBe(false);
  });

  it('is not told while it is not known what the graphic holds', () => {
    expect(whole(pair, { y: 2 }, { data: {} }).refused).toBe(false);
  });

  it('in non-real time is a load, over the data stored', () => {
    const load = (schema: JsonSchema, send: Data, data: Data) =>
      whole(schema, send, { mode: 'non-realtime', data, held: { x: 1 } });
    expect(load(one, { y: 2 }, {}).refused).toBe(false);
    expect(load(one, { y: 2 }, { x: 1 })).toEqual({
      refused: true,
      message: 'data must have at most 1 properties',
    });
    expect(load(one, { x: 'bad', y: 2 }, { x: 1 }).refused).toBe(false);
  });

  it('of a payload is what its fields break together', () => {
    const schema = object(
      { name: { type: 'string' }, title: { type: 'string' } },
      { anyOf: [{ required: ['name'] }, { required: ['title'] }] }
    );
    const payload = { kind: 'payload' } as const;
    expect(whole(schema, {}, payload)).toEqual({
      refused: true,
      message: 'needs name or title',
    });
    expect(whole(schema, { name: 1 }, payload).refused).toBe(false);
    const closed = { ...schema, additionalProperties: false };
    expect(whole(closed, { name: '', x: 1 }, payload).message).toBe(
      'x is not allowed'
    );
  });
});

// ------------------------------------------------- the same verdicts as core

/** Numbers from 0 to 1, the same in each run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const text = { type: 'string' };
const number = { type: 'number' };
const small = object(
  { a: number, b: text, on: { type: 'boolean', default: true } },
  { required: ['a'] }
);
/** The fields of one graphic: every keyword check() reads is in one. */
const fields: Record<string, JsonSchema> = {
  text: { type: 'string', minLength: 2, maxLength: 4 },
  code: { type: 'string', pattern: '^[a-c]+$' },
  broken: { type: 'string', pattern: '(' },
  range: { type: 'number', minimum: 0, maximum: 3 },
  open: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 3 },
  step: { type: 'integer', multipleOf: 2, default: 2 },
  on: { type: 'boolean' },
  choice: { enum: ['a', 'b', 1, null] },
  fixed: { const: { a: 1 } },
  nullable: { type: ['string', 'null'] },
  nothing: { type: 'null' },
  free: {},
  list: {
    type: 'array',
    minItems: 1,
    maxItems: 3,
    uniqueItems: true,
    items: { type: 'integer', minimum: 0 },
  },
  rows: { type: 'array', items: small },
  grid: { type: 'array', items: { type: 'array', items: number } },
  tuple: { type: 'array', items: [text, number] as unknown as JsonSchema },
  small,
  nested: object(
    { small, more: object({ small, n: { type: 'number', default: 4 } }) },
    { required: ['small', 'more'], default: { more: { n: 1 } } }
  ),
  counted: object(
    { a: number, b: text },
    { minProperties: 1, maxProperties: 2 }
  ),
  paired: object(
    { a: number, b: text },
    { dependentRequired: { a: ['b', 'c'] } }
  ),
  closed: object({ a: number }, { additionalProperties: false }),
  typed: object({ a: text }, { additionalProperties: number }),
  typedRows: { type: 'object', additionalProperties: small },
  undeclared: object({ a: number }, { required: ['a', 'b'] }),
  either: { anyOf: [text, small, { type: 'array', items: number }] },
  one: { oneOf: [number, { type: 'integer' }, small] },
  aOrB: object(
    { a: number, b: text },
    { anyOf: [{ required: ['a'] }, { required: ['b'] }] }
  ),
  onlyOne: object(
    { a: number, b: text },
    { oneOf: [{ required: ['a'] }, { required: ['b', 'c'] }] }
  ),
};
const keywords = [
  'additionalProperties',
  'anyOf',
  'const',
  'default',
  'dependentRequired',
  'enum',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'items',
  'maxItems',
  'maxLength',
  'maxProperties',
  'maximum',
  'minItems',
  'minLength',
  'minProperties',
  'minimum',
  'multipleOf',
  'oneOf',
  'pattern',
  'properties',
  'required',
  'type',
  'uniqueItems',
] satisfies (keyof JsonSchema)[];

/** Mostly what the schema asks for; now and then something else. */
function valueFor(schema: JsonSchema, random: () => number): unknown {
  const oneOf = <T>(items: readonly T[]) =>
    items[Math.floor(random() * items.length)]!;
  const anything = () =>
    oneOf([null, 'ab', '', '5', 'true', 0, 2, -1, 1.5, true, [], {}, [1, 1]]);
  if (random() < 0.12) return anything();
  const other = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (other.length > 0 && !schema.properties) {
    return valueFor(oneOf(other), random);
  }
  if (schema.const !== undefined && random() < 0.7) return schema.const;
  if (schema.enum && random() < 0.8) return oneOf(schema.enum);
  switch (Array.isArray(schema.type) ? oneOf(schema.type) : schema.type) {
    case 'string':
      return oneOf(['', 'a', 'ab', 'abc', 'abcab', 'xy']);
    case 'integer':
    case 'number':
      return oneOf([0, 1, 2, 3, 4, 2.5, -1, '2']);
    case 'boolean':
      return oneOf([true, false, 'true']);
    case 'null':
      return null;
    case 'array': {
      const { items } = schema;
      return Array.from({ length: Math.floor(random() * 4) }, () =>
        items && !Array.isArray(items) ? valueFor(items, random) : anything()
      );
    }
    case 'object': {
      const extra = schema.additionalProperties;
      const entries = Object.entries(schema.properties ?? {})
        .filter(() => random() < 0.8)
        .map(([key, sub]) => [key, valueFor(sub, random)]);
      for (const key of ['b', 'c', 'zz', 'toString']) {
        if (random() > 0.12 || entries.some(([k]) => k === key)) continue;
        entries.push([
          key,
          typeof extra === 'object' ? valueFor(extra, random) : anything(),
        ]);
      }
      return Object.fromEntries(entries) as unknown;
    }
    default:
      return anything();
  }
}

/** Some of the keys of its objects set to undefined, at every depth. */
function withUndefined(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) return value.map((v) => withUndefined(v, random));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      random() < 0.15 ? undefined : withUndefined(v, random),
    ])
  );
}

/**
 * Drafts of some of the fields, as a form may have them: it begins with the
 * defaults, where a required field that nothing is made up for is undefined.
 */
function* drafts(schema: JsonSchema, count: number, seed: number) {
  const random = seeded(seed);
  const defaults = createDefault(schema) as Data;
  yield defaults;
  for (let i = 0; i < count; i++) {
    const draft = valueFor({ ...schema, anyOf: undefined }, random);
    if (typeof draft === 'object' && draft && !Array.isArray(draft)) {
      yield draft as Data;
      yield { ...defaults, ...(withUndefined(draft, random) as Data) };
    }
  }
}

describe('the walk', () => {
  it('has a schema for every keyword core checks', () => {
    const found = new Set<string>();
    const visit = (schema: unknown): void => {
      if (typeof schema !== 'object' || schema === null) return;
      if (Array.isArray(schema)) return schema.forEach(visit);
      const node = schema as JsonSchema;
      for (const key of Object.keys(node)) found.add(key);
      for (const sub of Object.values(node.properties ?? {})) visit(sub);
      for (const sub of [
        node.items,
        node.additionalProperties,
        node.anyOf,
        node.oneOf,
      ]) {
        visit(sub);
      }
    };
    Object.values(fields).forEach(visit);
    expect([...found].sort()).toEqual(keywords);
  });

  it.each(Object.entries(fields))(
    'finds something wrong when check() does: %s',
    (name, schema) => {
      const random = seeded(name.length + 1);
      const verdicts = { right: 0, wrong: 0 };
      const json = object({ field: schema });
      const checker = new PayloadChecker([
        { id: 'a', name: 'a', schema: json as never },
      ]);
      for (let i = 0; i < 1500; i++) {
        const value = valueFor(schema, random);
        let refused: string | undefined;
        try {
          checker.check('a', { field: value });
        } catch (error) {
          refused = String(error);
        }
        const found = problems(json, { field: value }, 'payload');
        expect({ value, wrong: found.length > 0, refused }).toMatchObject({
          wrong: refused !== undefined,
        });
        // One problem per place, and no place twice.
        expect(new Set(found.map(([path]) => path)).size).toBe(found.length);
        verdicts[refused ? 'wrong' : 'right']++;
      }
      if (name !== 'free' && name !== 'tuple') {
        expect(verdicts.wrong).toBeGreaterThan(20);
      }
      if (name !== 'broken') expect(verdicts.right).toBeGreaterThan(20);
    }
  );
});

describe('the verdicts on random drafts', () => {
  const roots: Record<string, JsonSchema> = {
    'fields only': object(fields),
    'with required fields, and defaults for all of it': object(fields, {
      required: ['text', 'range', 'nested', 'list', 'free', 'either'],
      default: { nested: { small: { a: 1 } }, text: 'abc', list: [1] },
    }),
    'with what the fields break together': object(
      { a: number, b: text, c: small, d: { type: ['number', 'null'] } },
      {
        maxProperties: 3,
        dependentRequired: { a: ['b'] },
        anyOf: [{ required: ['a'] }, { required: ['c'] }, { required: ['d'] }],
      }
    ),
    'with typed extra keys': object(
      { a: number },
      { additionalProperties: { type: 'number', minimum: 1 } }
    ),
    'with no extra keys': object(
      { a: number, b: text },
      { additionalProperties: false, required: ['a', 'zz'] }
    ),
  };

  it.each(Object.entries(roots))(
    'of data are those of GraphicData.merge(): %s',
    (name, schema) => {
      const graphic = new GraphicData(schema as never);
      const { defaults } = graphic;
      const verdicts = { fine: 0, refused: 0 };
      let refusedWhole = 0;
      let held: Data = defaults;
      for (const draft of drafts(schema, 600, 7)) {
        const { data, refused, kept } = graphic.merge(held as never, draft);
        const found = problemsOf(schema as ObjectSchema, draft, {
          kind: 'data',
        });
        const whole = wholeOf(schema as ObjectSchema, draft, {
          kind: 'data',
          mode: 'realtime',
          held,
        });
        expect({ draft, whole: whole.refused }).toEqual({ draft, whole: kept });
        if (kept) refusedWhole++;
        // Each field alone: one refused whole says nothing of the others.
        for (const [key, value] of Object.entries(draft)) {
          const alone = graphic.merge(
            defaults,
            Object.fromEntries([[key, value]])
          );
          const inField = alone.problems.some(
            (p) => !p.endsWith('kept the data before')
          );
          const has = found.some(({ path }) => path[0] === key);
          expect({ key, value, has }).toEqual({ key, value, has: inField });
          verdicts[inField ? 'refused' : 'fine']++;
        }
        if (!kept) {
          expect(refused).toEqual([
            ...new Set(
              found
                .map(({ path }) => String(path[0]))
                // Said to be unknown, but not sent.
                .filter((key) => draft[key] !== undefined)
            ),
          ]);
          held = data;
        }
      }
      expect(verdicts.fine).toBeGreaterThan(100);
      expect(verdicts.refused).toBeGreaterThan(100);
      if (name === 'with what the fields break together') {
        expect(refusedWhole).toBeGreaterThan(50);
        expect(refusedWhole).toBeLessThan(1000);
      }
    },
    // Seconds alone, and more beside the other files.
    30_000
  );

  it.each(Object.entries(roots))(
    'of a payload are those of PayloadChecker.check(): %s',
    (_, schema) => {
      const checker = new PayloadChecker([
        { id: 'a', name: 'a', schema: schema as never },
      ]);
      for (const draft of drafts(schema, 600, 11)) {
        let refused = false;
        try {
          checker.check('a', draft);
        } catch {
          refused = true;
        }
        const options = { kind: 'payload', mode: 'realtime' } as const;
        const found = problemsOf(schema as ObjectSchema, draft, options);
        const whole = wholeOf(schema as ObjectSchema, draft, options);
        expect({ draft, bad: found.length > 0 || whole.refused }).toEqual({
          draft,
          bad: refused,
        });
      }
    }
  );
});
