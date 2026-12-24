import { gdd, Type } from '@taktful/schema';
import Value from 'typebox/value';
import { describe, expect, test } from 'vitest';
import {
  allowsNull,
  check,
  convert,
  createDefault,
  ignoredKeywords,
  invalidExamples,
  invalidPatterns,
  type JsonSchema,
} from '../src/check.ts';

const schema = Type.Object({
  name: gdd.singleLine({ default: 'Alexandra', maxLength: 12, minLength: 1 }),
  size: Type.Integer({ default: 32, minimum: 16, maximum: 56 }),
  share: gdd.percentage({ default: 0.5, minimum: 0, maximum: 1 }),
  color: gdd.colorRRGGBB({ default: '#2dd17d' }),
  choice: gdd.select(['one', 'two'], { default: 'one' }),
  many: gdd.selectMultiple([1, 2, 3], { default: [1] }),
  on: Type.Boolean({ default: false }),
  rows: Type.Array(
    Type.Object({
      text: Type.String(),
      percentage: Type.Number({ minimum: 0 }),
    }),
    { default: [], maxItems: 3 }
  ),
  note: Type.Optional(Type.String()),
});
const json = schema as unknown as JsonSchema;

const values: unknown[] = [
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [2, 3],
    on: true,
    rows: [{ text: 'a', percentage: 1 }],
  },
  {
    name: '',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'A name that is too long',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40.5,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 99,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#ABCDEF',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'three',
    many: [],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [4],
    on: true,
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: 'yes',
    rows: [],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [{ text: 1, percentage: 1 }],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [{}, {}, {}, {}],
  },
  {
    name: 'Egil',
    size: 40,
    share: 0.2,
    color: '#000000',
    choice: 'two',
    many: [],
    on: true,
    rows: [],
    note: 5,
  },
  { size: 40 },
  'not an object',
];

describe('check', () => {
  test.each(values.map((v, i) => [i, v]))(
    'agrees with TypeBox on value %i',
    (_i, value) => {
      expect(check(json, value) === undefined).toBe(Value.Check(schema, value));
    }
  );

  test('an invalid pattern is reported, not thrown', () => {
    expect(check({ type: 'string', pattern: '[' }, 'a')).toMatch(
      /invalid pattern/
    );
  });

  test('uniqueItems, which GDD allows', () => {
    const list = { type: 'array', uniqueItems: true } as JsonSchema;
    expect(check(list, ['a', 'b'])).toBeUndefined();
    expect(check(list, ['a', 'a'])).toBe('value must have unique items');
    const strict = Type.Array(Type.String(), { uniqueItems: true });
    expect(Value.Check(strict, ['a', 'a'])).toBe(false);
    // Objects are equal whatever the order of their keys.
    expect(
      check(list, [
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ])
    ).toBe('value must have unique items');
    expect(
      check(list, [
        [1, 2],
        [2, 1],
      ])
    ).toBeUndefined();
  });

  test('enum and const compare objects whatever the order of their keys', () => {
    const point = {
      type: 'object',
      enum: [
        { x: 0, y: 0 },
        { x: 1, y: 2 },
      ],
    } as JsonSchema;
    expect(check(point, { y: 2, x: 1 })).toBeUndefined();
    expect(check(point, { x: 2, y: 1 })).toMatch(/must be one of/);
    const fixed = { const: { a: 1, b: [1, 2] } } as JsonSchema;
    expect(check(fixed, { b: [1, 2], a: 1 })).toBeUndefined();
    expect(check(fixed, { a: 1, b: [2, 1] })).toMatch(/must be/);
  });

  test('enum of strings, numbers, booleans and null', () => {
    const strings = { enum: ['a', 'b', '\ud800', ''] } as JsonSchema;
    expect(check(strings, 'b')).toBeUndefined();
    expect(check(strings, '')).toBeUndefined();
    // A lone surrogate is its own string, not U+FFFD.
    expect(check(strings, '\ud800')).toBeUndefined();
    expect(check(strings, '�')).toMatch(/must be one of/);
    expect(check(strings, 'c')).toBe(
      'value must be one of "a", "b", "\\ud800", ""'
    );
    // A string is not the number it spells, nor an object holding it.
    const numbers = { enum: [0, 1.5, 2] } as JsonSchema;
    expect(check(numbers, 1.5)).toBeUndefined();
    expect(check(numbers, -0)).toBeUndefined();
    expect(check(numbers, '2')).toMatch(/must be one of/);
    expect(check(numbers, NaN)).toBe('value must be a number');
    expect(check({ enum: [-0] } as JsonSchema, 0)).toBeUndefined();
    const flags = { enum: [true] } as JsonSchema;
    expect(check(flags, true)).toBeUndefined();
    expect(check(flags, false)).toMatch(/must be one of/);
    expect(check(flags, 'true')).toMatch(/must be one of/);
    const nothing = { enum: [null] } as JsonSchema;
    expect(check(nothing, null)).toBeUndefined();
    expect(check(nothing, 0)).toMatch(/must be one of/);
    expect(check(nothing, 'null')).toMatch(/must be one of/);
  });

  test('Infinity is not null, as its type says', () => {
    // JSON turns Infinity into null, but check() sees the value itself:
    // data and payloads reach it as parsed JSON, so this only matters to a
    // direct call, and there Infinity is a number, which `type: null` refuses.
    expect(check({ type: 'null' }, Infinity)).toBe('value must be null');
    expect(check({ enum: [null] } as JsonSchema, Infinity)).toMatch(
      /must be one of/
    );
    expect(check({ const: null }, -Infinity)).toBe('value must be null');
    expect(check({ enum: [Infinity] } as JsonSchema, null)).toMatch(
      /must be one of/
    );
  });

  test('enum mixing objects, arrays and primitives', () => {
    const mixed = {
      enum: ['a', 1, null, { x: 1, y: [1, 2] }, [1, { b: 2, a: 1 }], '{}'],
    } as JsonSchema;
    expect(check(mixed, 'a')).toBeUndefined();
    expect(check(mixed, 1)).toBeUndefined();
    expect(check(mixed, null)).toBeUndefined();
    expect(check(mixed, { y: [1, 2], x: 1 })).toBeUndefined();
    expect(check(mixed, [1, { a: 1, b: 2 }])).toBeUndefined();
    expect(check(mixed, '{}')).toBeUndefined();
    // An object is not the string of its JSON, nor a string an object.
    expect(check(mixed, {})).toMatch(/must be one of/);
    expect(check(mixed, ['a'])).toMatch(/must be one of/);
    expect(check(mixed, { x: 1, y: [2, 1] })).toMatch(/must be one of/);
    expect(check(mixed, '{"x":1,"y":[1,2]}')).toMatch(/must be one of/);
    // The same again, from the entries' remembered forms.
    expect(check(mixed, { y: [1, 2], x: 1 })).toBeUndefined();
    expect(check(mixed, { x: 2 })).toMatch(/must be one of/);
  });

  test('const of each kind', () => {
    expect(check({ const: 'on' }, 'on')).toBeUndefined();
    expect(check({ const: 'on' }, 'off')).toBe('value must be "on"');
    expect(check({ const: 3 }, 3)).toBeUndefined();
    expect(check({ const: 0 }, -0)).toBeUndefined();
    expect(check({ const: 3 }, '3')).toBe('value must be 3');
    expect(check({ const: false }, false)).toBeUndefined();
    expect(check({ const: false }, 0)).toBe('value must be false');
    expect(check({ const: null }, null)).toBeUndefined();
    expect(check({ const: null }, {})).toBe('value must be null');
    expect(check({ const: [1, 2] }, [1, 2])).toBeUndefined();
    expect(check({ const: [1, 2] }, '[1,2]')).toBe('value must be [1,2]');
    expect(
      check({ const: { a: { c: 1, b: 2 } } }, { a: { b: 2, c: 1 } })
    ).toBeUndefined();
    expect(check({ const: { a: 1 } }, 'a')).toBe('value must be {"a":1}');
  });

  test('object constraints GDD allows', () => {
    const item = {
      type: 'object',
      minProperties: 1,
      maxProperties: 2,
      dependentRequired: { b: ['a'] },
    } as JsonSchema;
    expect(check(item, {})).toBe('value must have at least 1 properties');
    expect(check(item, { a: 1, b: 2, c: 3 })).toBe(
      'value must have at most 2 properties'
    );
    expect(check(item, { b: 2 })).toBe('a is required with b');
    expect(check(item, { a: 1, b: 2 })).toBeUndefined();
  });

  test('oneOf means exactly one; NaN is not a number', () => {
    const one = {
      oneOf: [{ type: 'number' }, { type: 'integer' }],
    } as JsonSchema;
    expect(check(one, 1.5)).toBeUndefined();
    expect(check(one, 2)).toBe(
      'value matches more than one of the alternatives'
    );
    expect(check({ type: 'number', minimum: 0 }, NaN)).toBe(
      'value must be a number'
    );
  });

  test('an anyOf of required fields names them', () => {
    const either = {
      type: 'object',
      anyOf: [{ required: ['name'] }, { required: ['title'] }],
    } as JsonSchema;
    expect(check(either, { name: 'N' })).toBeUndefined();
    expect(check(either, {})).toBe('value needs name or title');
    // The data's root, a payload, a field of either.
    expect(check(either, {}, '', 'data')).toBe('data needs name or title');
    expect(check(either, {}, 'payload')).toBe('payload needs name or title');
    expect(check({ items: either }, [{ title: 'T' }, {}], 'rows')).toBe(
      'rows[1] needs name or title'
    );
    const groups = (...required: string[][]) =>
      ({ anyOf: required.map((r) => ({ required: r })) }) as JsonSchema;
    expect(check(groups(['a'], ['b'], ['c']), {})).toBe(
      'value needs a, b or c'
    );
    expect(check(groups(['a'], ['b', 'c']), { b: 1 })).toBe(
      'value needs a or both b and c'
    );
    expect(check(groups(['a'], ['b', 'c'], ['d']), {})).toBe(
      'value needs a, or both b and c, or d'
    );
    expect(check(groups(['a', 'b', 'c']), {})).toBe(
      'value needs all of a, b and c'
    );
    // A group of several fields before the last ends at a comma.
    expect(check(groups(['a', 'b'], ['c']), {})).toBe(
      'value needs both a and b, or c'
    );
    expect(check(groups(['a', 'b', 'c'], ['d'], ['e']), {})).toBe(
      'value needs all of a, b and c, or d, or e'
    );
    // Annotations change nothing.
    expect(
      check(
        {
          anyOf: [{ required: ['a'], title: 'A' }, { required: ['b'] }],
        } as JsonSchema,
        {}
      )
    ).toBe('value needs a or b');
  });

  test('an anyOf that asks more than fields gives each alternative its problem', () => {
    // Item 23: one of two text fields filled in.
    const filled = {
      type: 'object',
      anyOf: [
        { required: ['name'], properties: { name: { minLength: 1 } } },
        { required: ['title'], properties: { title: { minLength: 1 } } },
      ],
    } as JsonSchema;
    expect(check(filled, { name: '' }, '', 'data')).toBe(
      'data matches none of the alternatives (name must be at least 1 characters; title is required)'
    );
    expect(check(filled, { name: '', title: '' }, 'payload')).toBe(
      'payload matches none of the alternatives (payload.name must be at least 1 characters; payload.title must be at least 1 characters)'
    );
    expect(check({ anyOf: [{ type: 'string' }, { minimum: 3 }] }, 2)).toBe(
      'value matches none of the alternatives (value must be string; value must be >= 3)'
    );
  });

  test('nested alternatives are each checked once', () => {
    // Each level checked its alternatives again for the message, so the
    // work doubled with each level.
    let reads = 0;
    let schema = {
      get type() {
        reads++;
        return 'string';
      },
    } as JsonSchema;
    for (let i = 0; i < 20; i++) schema = { anyOf: [schema] };
    expect(check(schema, 5)).toBe(
      `value matches none of the alternatives (${'value matches none of the alternatives ('.repeat(19)}value must be string${')'.repeat(19)})`
    );
    expect(reads).toBeLessThan(10);
    reads = 0;
    let one = { oneOf: [schema] } as JsonSchema;
    for (let i = 0; i < 20; i++) one = { oneOf: [one] };
    check(one, 5);
    expect(reads).toBeLessThan(10);
  });

  test('a oneOf of required fields names them', () => {
    const one = {
      type: 'object',
      oneOf: [{ required: ['name'] }, { required: ['title'] }],
    } as JsonSchema;
    expect(check(one, { name: 'N' }, '', 'data')).toBeUndefined();
    expect(check(one, {}, '', 'data')).toBe(
      'data needs exactly one of name or title'
    );
    expect(check(one, { name: 'N', title: 'T' }, '', 'data')).toBe(
      'data needs exactly one of name or title; it has name and title'
    );
    expect(check({ items: one }, [{}], 'rows')).toBe(
      'rows[0] needs exactly one of name or title'
    );
    const groups = (...required: string[][]) =>
      ({ oneOf: required.map((r) => ({ required: r })) }) as JsonSchema;
    expect(check(groups(['a'], ['b', 'c'], ['d']), { b: 1 })).toBe(
      'value needs exactly one of a, or both b and c, or d'
    );
    expect(check(groups(['a'], ['b'], ['c']), { a: 1, b: 2, c: 3 })).toBe(
      'value needs exactly one of a, b or c; it has a, b and c'
    );
    expect(check(groups(['a', 'b'], ['c'], ['d']), { a: 1, b: 2, c: 3 })).toBe(
      'value needs exactly one of both a and b, or c, or d; it has a, b and c'
    );
    // Alternatives that overlap: each field once.
    expect(check(groups(['a'], ['a', 'b']), { a: 1, b: 2 })).toBe(
      'value needs exactly one of a or both a and b; it has a and b'
    );
    // A single alternative: what it needs, as for an anyOf.
    expect(check(groups(['a']), {})).toBe('value needs a');
    // Any value but an object matches every such alternative.
    expect(check(groups(['a'], ['b']), 5)).toBe(
      'value matches more than one of the alternatives'
    );
  });

  test('a oneOf that asks more than fields gives each alternative its problem', () => {
    const filled = {
      type: 'object',
      oneOf: [
        { required: ['name'], properties: { name: { minLength: 1 } } },
        { required: ['title'], properties: { title: { minLength: 1 } } },
      ],
    } as JsonSchema;
    expect(check(filled, { name: '' }, '', 'data')).toBe(
      'data matches none of the alternatives (name must be at least 1 characters; title is required)'
    );
    expect(check(filled, { name: 'N', title: 'T' }, '', 'data')).toBe(
      'data matches more than one of the alternatives'
    );
  });

  test('counts code points, not UTF-16 units', () => {
    expect(check({ type: 'string', maxLength: 2 }, '😀😀')).toBeUndefined();
  });

  test('messages name the field', () => {
    expect(check(json, { ...(values[0] as object), size: 99 })).toBe(
      'size must be <= 56'
    );
    expect(
      check(json, {
        ...(values[0] as object),
        rows: [{ text: 'a', percentage: -1 }],
      })
    ).toBe('rows[0].percentage must be >= 0');
  });
});

describe('invalidPatterns', () => {
  test('finds patterns that do not compile with the u flag, wherever they are', () => {
    const schema = {
      type: 'object',
      properties: {
        phone: { type: 'string', pattern: '^\\d{3}\\-\\d{4}$' },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string', pattern: '[\\w-.]' } },
          },
        },
        fine: { type: 'string', pattern: '^[a-z]+$', default: 'a' },
        value: { type: 'object', default: { pattern: '(' } },
        // A field named like a keyword is a field.
        default: { type: 'string', pattern: '[' },
        // A GDD label under a key named "pattern" is not a pattern.
        fill: {
          type: 'string',
          enum: ['solid', 'pattern'],
          gddOptions: { labels: { solid: 'Solid', pattern: 'Dots :)' } },
        },
      },
    };
    expect(invalidPatterns(schema)).toEqual([
      'schema.properties.phone.pattern ^\\d{3}\\-\\d{4}$ is not a valid pattern',
      'schema.properties.rows.items.properties.id.pattern [\\w-.] is not a valid pattern',
      'schema.properties.default.pattern [ is not a valid pattern',
    ]);
  });
});

describe('invalidExamples', () => {
  test('finds examples their own schema refuses, wherever they are, with why', () => {
    const schema = gdd.object({
      name: gdd.singleLine({ examples: ['Sam', 7 as unknown as string] }),
      size: gdd.integer({ minimum: 1, examples: [0, 2] }),
      rows: gdd.list(
        gdd.object({
          rank: gdd.integer({ examples: [1.5] }),
          name: gdd.singleLine(),
        }),
        { examples: [[{ rank: 1, name: 'A' }], [{ rank: 2 }]] }
      ),
      // Fine: nothing reported.
      side: gdd.select(['left', 'right'], { examples: ['right'] }),
    });
    expect(invalidExamples(schema)).toEqual([
      'schema.properties.name.examples[1] must be string',
      'schema.properties.size.examples[0] must be >= 1',
      'schema.properties.rows.examples[1][0].name is required',
      'schema.properties.rows.items.properties.rank.examples[0] must be integer',
    ]);
    expect(invalidExamples(schema, 'payload')[0]).toMatch(
      /^payload\.properties/
    );
  });
});

describe('createDefault', () => {
  test('matches TypeBox', () => {
    expect(createDefault(json)).toEqual(Value.Create(schema));
  });

  test('a root default of {} gives what no root default gives', () => {
    const team = gdd.object({ code: gdd.string() });
    const without = gdd.object({ team }) as unknown as JsonSchema;
    const empty = gdd.object(
      { team },
      { default: {} }
    ) as unknown as JsonSchema;
    expect(createDefault(without)).toEqual({ team: { code: '' } });
    expect(createDefault(empty)).toEqual({ team: { code: '' } });
  });

  test("what a default doesn't give, a required field's own defaults fill in, the default's first", () => {
    const schema = gdd.object(
      {
        team: gdd.object(
          {
            name: gdd.string(),
            code: gdd.string(),
            colors: gdd.object({ main: gdd.colorRRGGBB() }),
            size: gdd.integer({ default: 3 }),
            note: Type.Optional(gdd.string()),
          },
          { default: { code: 'T', colors: {} } }
        ),
      },
      { default: { team: { name: 'Root' } } }
    ) as unknown as JsonSchema;
    expect(createDefault(schema)).toEqual({
      team: {
        name: 'Root',
        code: 'T',
        colors: { main: '' },
        size: 3,
      },
    });
  });
});

describe('convert', () => {
  test('numbers and booleans from strings', () => {
    expect(convert({ type: 'integer' }, '48')).toBe(48);
    expect(convert({ type: 'number' }, 'x')).toBe('x');
    expect(convert({ type: 'boolean' }, 'true')).toBe(true);
    expect(convert({ type: 'string' }, '48')).toBe('48');
  });

  test('at every depth: nested objects, list items, additionalProperties', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        team: {
          type: 'object',
          properties: {
            score: { type: 'integer' },
            home: { type: 'boolean' },
            code: { type: 'string' },
          },
        },
        times: { type: 'array', items: { type: 'number' } },
        rows: {
          type: 'array',
          items: { type: 'object', properties: { value: { type: 'number' } } },
        },
        extra: { type: 'object', additionalProperties: { type: 'integer' } },
      },
    };
    const given = {
      team: { score: '5', home: 'true', code: '7' },
      times: ['1.5', 'x', 2],
      rows: [{ value: '3' }, { value: 4 }],
      extra: { a: '1' },
      other: { score: '5' },
    };
    const before = structuredClone(given);
    const converted = convert(schema, given) as typeof given;
    expect(converted).toEqual({
      team: { score: 5, home: true, code: '7' },
      times: [1.5, 'x', 2],
      rows: [{ value: 3 }, { value: 4 }],
      extra: { a: 1 },
      other: { score: '5' },
    });
    // The given value is not changed; what has nothing to convert is reused.
    expect(given).toEqual(before);
    expect(converted.rows[1]).toBe(given.rows[1]);
    expect(converted.other).toBe(given.other);
    const plain = { team: { score: 5 } };
    expect(convert(schema, plain)).toBe(plain);
  });

  test('a field named "__proto__" is converted as a field', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: Object.fromEntries([['__proto__', { type: 'integer' }]]),
    };
    const converted = convert(
      schema,
      JSON.parse('{"__proto__":"5"}')
    ) as Record<string, unknown>;
    expect(Object.getPrototypeOf(converted)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(converted, '__proto__')?.value).toBe(
      5
    );
  });
});

describe('ignoredKeywords', () => {
  test('is empty for the schemas the helpers make', () => {
    expect(ignoredKeywords(schema)).toEqual([]);
  });

  test('finds the keywords check() does not apply, wherever they are', () => {
    const tags = {
      type: 'array',
      items: { type: 'string' },
      contains: { const: 'news' },
      minContains: 1,
    };
    const found = ignoredKeywords({
      type: 'object',
      properties: {
        tags,
        pair: {
          type: 'array',
          items: [{ type: 'string' }, { type: 'number' }],
        },
        either: { anyOf: [{ type: 'string', not: { const: '' } }] },
        // A field named like a keyword is a field.
        contains: { type: 'string' },
      },
      patternProperties: { '^x-': { type: 'string' } },
      $ref: '#/$defs/thing',
    });
    expect(found).toEqual([
      'schema.patternProperties',
      'schema.$ref',
      'schema.properties.tags.contains',
      'schema.properties.tags.minContains',
      'schema.properties.pair.items (a list)',
      'schema.properties.either.anyOf[0].not',
    ]);
  });

  test('values those keywords refuse pass check()', () => {
    // The reason for the warning: Ajv would refuse this list.
    const tags = {
      type: 'array',
      items: { type: 'string' },
      contains: { const: 'news' },
    } as JsonSchema;
    expect(check(tags, ['sport'])).toBeUndefined();
  });
});

describe('allowsNull()', () => {
  test('null by type, const, enum or an alternative at any depth', () => {
    const schemas: JsonSchema[] = [
      { type: 'null' },
      { type: ['string', 'null'] },
      { const: null },
      { enum: ['a', null] },
      { anyOf: [{ type: 'string' }, { type: 'null' }] },
      { oneOf: [{ type: 'string' }, { anyOf: [{ const: null }] }] },
    ];
    for (const s of schemas)
      expect(allowsNull(s), JSON.stringify(s)).toBe(true);
  });

  test('not otherwise', () => {
    const schemas: JsonSchema[] = [
      {},
      { type: 'string', default: null },
      { type: ['string', 'number'] },
      { enum: ['null'] },
      { anyOf: [{ type: 'string' }, { type: 'number' }] },
    ];
    for (const s of schemas)
      expect(allowsNull(s), JSON.stringify(s)).toBe(false);
  });
});
