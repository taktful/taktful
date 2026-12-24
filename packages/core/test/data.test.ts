import { describe, expect, test } from 'vitest';
import { gdd, Type } from '@taktful/schema';
import { GraphicData, PayloadChecker, type MergeResult } from '../src/data.ts';
import { UnsupportedError } from '../src/protocol.ts';

const schema = Type.Object({
  name: gdd.singleLine({ default: 'Alexandra', maxLength: 12 }),
  size: Type.Integer({ default: 32, minimum: 16, maximum: 56 }),
  color: gdd.colorRRGGBB({ default: '#2dd17d' }),
  note: Type.Optional(Type.String()),
  subtitle: Type.Union([Type.String(), Type.Null()], { default: null }),
});

describe('GraphicData', () => {
  const store = new GraphicData(schema);

  test('defaults come from the schema', () => {
    expect(store.defaults).toEqual({
      name: 'Alexandra',
      size: 32,
      color: '#2dd17d',
      subtitle: null,
    });
  });

  test('a partial update keeps the other fields', () => {
    const { data, problems } = store.merge(store.defaults, { size: 40 });
    expect(data).toEqual({ ...store.defaults, size: 40 });
    expect(problems).toEqual([]);
  });

  test('null resets a field to its default', () => {
    const changed = store.merge(store.defaults, { name: 'Egil' }).data;
    expect(store.merge(changed, { name: null }).data.name).toBe('Alexandra');
  });

  test('null is a value where the schema allows it', () => {
    const set = store.merge(store.defaults, { subtitle: 'Sub' }).data;
    expect(store.merge(set, { subtitle: null }).data.subtitle).toBeNull();
  });

  test('null is a value where a const allows it', () => {
    const modes = new GraphicData(
      Type.Object({
        mode: Type.Union(
          [Type.Literal('auto'), Type.Unsafe<null>({ const: null })],
          {
            default: 'auto',
          }
        ),
      })
    );
    const { data, problems } = modes.merge(modes.defaults, { mode: null });
    expect(data.mode).toBeNull();
    expect(problems).toEqual([]);
  });

  test('strings that are numbers are converted', () => {
    expect(store.merge(store.defaults, { size: '48' }).data.size).toBe(48);
  });

  test('an optional list distinguishes empty from absent only if it allows empty (issue 1, item 144)', () => {
    const lists = new GraphicData(
      Type.Object({
        any: Type.Optional(Type.Array(Type.String())),
        nonempty: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
      })
    );
    expect(lists.defaults).toEqual({});
    const { data, problems } = lists.merge(lists.defaults, {
      any: [],
      nonempty: [],
    });
    expect(data).toEqual({ any: [] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('nonempty');
  });

  test('numbers 1 and 0 are invalid booleans (issue 1, item 144)', () => {
    const flags = new GraphicData(
      Type.Object({ flag: Type.Optional(Type.Boolean()) })
    );
    for (const flag of [1, 0]) {
      const { data, problems } = flags.merge(flags.defaults, { flag });
      expect(data).toEqual({});
      expect(problems).toHaveLength(1);
    }
  });

  test('an invalid field keeps its previous value and is reported', () => {
    const { data, problems } = store.merge(
      { ...store.defaults, size: 40 },
      { size: 99, color: '#2DD17D', name: 'Arthur' }
    );
    expect(data).toEqual({ ...store.defaults, size: 40, name: 'Arthur' });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toBe('size must be <= 56, kept 40');
  });

  test('unknown fields are reported, vendor fields are not', () => {
    const { problems } = store.merge(store.defaults, { v_x: 1, other: 2 });
    expect(problems).toEqual(['other: unknown, ignored']);
  });

  test('the defaults are a new copy each time', () => {
    const list = new GraphicData(
      Type.Object({
        items: Type.Array(Type.String(), { default: ['a'] }),
      })
    );
    const first = list.defaults as { items: string[] };
    first.items.push('b');
    expect(list.defaults).toEqual({ items: ['a'] });
    // A field reset by null gets a copy too.
    const reset = list.merge(list.defaults, { items: null }).data as {
      items: string[];
    };
    reset.items.push('c');
    expect(list.merge(list.defaults, { items: null }).data).toEqual({
      items: ['a'],
    });
  });

  test('non-objects are ignored', () => {
    expect(store.merge(store.defaults, 'x').problems).toHaveLength(1);
    const defaults = store.defaults;
    expect(store.merge(defaults, undefined).data).toBe(defaults);
  });

  test('keys that only exist on Object.prototype are not fields', () => {
    const store = new GraphicData(schema);
    const { data, problems } = store.merge(
      store.defaults,
      JSON.parse('{"constructor":"x","toString":"y","__proto__":{"a":1}}')
    );
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
    expect(Object.hasOwn(data, 'constructor')).toBe(false);
    expect(problems).toEqual([
      'constructor: unknown, ignored',
      'toString: unknown, ignored',
      '__proto__: unknown, ignored',
    ]);
  });

  test('the whole object is checked: fields together may break a limit', () => {
    const limited = Type.Object(
      { a: Type.Optional(Type.String()), b: Type.Optional(Type.String()) },
      { maxProperties: 1 }
    );
    const store = new GraphicData(limited);
    const one = store.merge(store.defaults, { a: 'A' });
    expect(one.data).toEqual({ a: 'A' });
    expect(one.problems).toEqual([]);
    const two = store.merge(one.data, { b: 'B' });
    expect(two.data).toEqual({ a: 'A' });
    expect(two.problems).toEqual([
      'data must have at most 1 properties, kept the data before',
    ]);
  });

  test('null clears an optional field without a default', () => {
    const optional = Type.Object({
      name: Type.String({ default: 'A' }),
      logo: Type.Optional(Type.String()),
    });
    const store = new GraphicData(optional);
    const loaded = store.merge(store.defaults, { name: 'Sam', logo: null });
    expect(loaded.data).toEqual({ name: 'Sam' });
    expect(loaded.problems).toEqual([]);
    const set = store.merge(loaded.data, { logo: 'a.png' });
    const cleared = store.merge(set.data, { logo: null, name: 'Kim' });
    expect(cleared.data).toEqual({ name: 'Kim' });
    expect(cleared.problems).toEqual([]);
  });

  test('fields named like Object members are fields', () => {
    // As JSON gives them: an own "__proto__" key.
    const odd = Type.Object(
      Object.fromEntries([
        ['__proto__', Type.String({ default: 'A' })],
        ['constructor', Type.Optional(Type.String())],
      ])
    );
    const store = new GraphicData(odd);
    expect(JSON.stringify(store.defaults)).toBe('{"__proto__":"A"}');
    const patch = JSON.parse('{"__proto__":"B","constructor":"c"}');
    const set = store.merge(store.defaults, patch);
    expect(set.problems).toEqual([]);
    expect(JSON.stringify(set.data)).toBe(
      '{"__proto__":"B","constructor":"c"}'
    );
    // null clears the optional one; no inherited fallback.
    const cleared = store.merge(set.data, { constructor: null });
    expect(cleared.problems).toEqual([]);
    expect(JSON.stringify(cleared.data)).toBe('{"__proto__":"B"}');
    // Set when it was not there before: a field, not the prototype.
    const optional = new GraphicData(
      Type.Object(
        Object.fromEntries([['__proto__', Type.Optional(Type.String())]])
      )
    );
    const added = optional.merge(
      optional.defaults,
      JSON.parse('{"__proto__":"C"}')
    );
    expect(JSON.stringify(added.data)).toBe('{"__proto__":"C"}');
  });

  test('an undefined field is absent, as in JSON', () => {
    const { data, problems } = store.merge(store.defaults, {
      name: undefined,
      size: 40,
    });
    expect(problems).toEqual([]);
    expect(data).toEqual({ ...store.defaults, size: 40 });
  });

  test('a value JSON cannot carry is kept out, as a problem', () => {
    const list = new GraphicData(
      Type.Object({
        items: Type.Array(Type.Object({ t: Type.String() }), { default: [] }),
      })
    );
    const { data, problems } = list.merge(list.defaults, {
      items: [{ t: 'a', extra: () => 1 }],
    });
    // A function under a key is dropped, as JSON drops it.
    expect(data).toEqual({ items: [{ t: 'a' }] });
    expect(problems).toEqual([]);
    const cycle: Record<string, unknown> = { t: 'a' };
    cycle.self = cycle;
    expect(
      list.merge(list.defaults, { items: [{ t: 'b', n: 1n }] }).problems
    ).toEqual(['items is not JSON, kept []']);
    expect(list.merge(list.defaults, { items: [cycle] }).problems).toEqual([
      'items is not JSON, kept []',
    ]);
  });

  test('a value is checked as it arrives over JSON', () => {
    // Infinity becomes null over JSON, which a number field refuses.
    const { data, problems } = store.merge(store.defaults, { size: Infinity });
    expect(data).toEqual(store.defaults);
    expect(problems).toEqual(['size must be integer, kept 32']);
  });
});

describe('GraphicData: what merge() took and refused, by key', () => {
  const store = new GraphicData(schema);
  const verdict = (
    graphic: {
      defaults: unknown;
      merge(current: never, patch: unknown): MergeResult<unknown>;
    },
    patch: unknown,
    current: unknown = graphic.defaults
  ) => {
    const { taken, refused, kept } = graphic.merge(current as never, patch);
    return { taken, refused, kept };
  };

  test('keys applied are taken, keys refused or unknown are refused, in the order sent', () => {
    expect(
      verdict(store, { size: 99, name: 'Egil', other: 1, color: '#ffffff' })
    ).toEqual({
      taken: ['name', 'color'],
      refused: ['size', 'other'],
      kept: false,
    });
  });

  test('a null that resets, a null that clears, and one that is a value are taken', () => {
    const patch = { name: null, note: null, subtitle: null };
    expect(verdict(store, patch)).toEqual({
      taken: ['name', 'note', 'subtitle'],
      refused: [],
      kept: false,
    });
  });

  test('a converted value, and one equal to what was there, are taken', () => {
    expect(verdict(store, { size: '48', name: 'Alexandra' })).toEqual({
      taken: ['size', 'name'],
      refused: [],
      kept: false,
    });
  });

  test('a value JSON cannot carry is refused', () => {
    expect(verdict(store, { size: 1n, name: () => {} })).toEqual({
      taken: [],
      refused: ['size', 'name'],
      kept: false,
    });
  });

  test('unknown vendor keys and undefined are in neither list', () => {
    expect(
      verdict(store, { v_x: 1, name: undefined, other: undefined })
    ).toEqual({ taken: [], refused: [], kept: false });
    // A vendor key the schema declares is a field like any other.
    const vendor = new GraphicData(
      Type.Object({ v_x: Type.Optional(Type.String()) })
    );
    expect(verdict(vendor, { v_x: 'a' }).taken).toEqual(['v_x']);
    expect(verdict(vendor, { v_x: 1 }).refused).toEqual(['v_x']);
  });

  test('tells a bad field in an object from a bad field named with a dot', () => {
    const dotted = new GraphicData(
      Type.Object({
        a: Type.Optional(Type.Object({ b: Type.Number() })),
        'a.b': Type.Optional(Type.Number()),
      })
    );
    const inside = dotted.merge(dotted.defaults, { a: { b: 'x' } });
    const named = dotted.merge(dotted.defaults, { 'a.b': 'x' });
    expect(inside.problems).toEqual(named.problems);
    expect(inside.refused).toEqual(['a']);
    expect(named.refused).toEqual(['a.b']);
  });

  test('a whole refused keeps the data before: nothing taken, every key sent refused', () => {
    const limited = new GraphicData(
      Type.Object(
        {
          a: Type.Optional(Type.Number()),
          b: Type.Optional(Type.Number()),
          c: Type.Optional(Type.Number()),
        },
        { maxProperties: 1 }
      )
    );
    const before = { a: 1 };
    const patch = { b: 2, other: 1, v_x: 1, c: 'bad', a: undefined };
    const result = limited.merge(before, patch);
    expect(result.data).toBe(before);
    expect(result).toMatchObject({
      taken: [],
      refused: ['b', 'other', 'c'],
      kept: true,
    });
    // A field refused first can leave a whole that passes.
    expect(verdict(limited, { a: 'bad', b: 2 }, {})).toEqual({
      taken: ['b'],
      refused: ['a'],
      kept: false,
    });
  });

  test('no patch keeps nothing back; one that is not an object is refused whole', () => {
    for (const patch of [undefined, null, {}]) {
      expect(verdict(store, patch)).toEqual({
        taken: [],
        refused: [],
        kept: false,
      });
    }
    for (const patch of ['x', 5, ['a']]) {
      expect(verdict(store, patch)).toEqual({
        taken: [],
        refused: [],
        kept: true,
      });
    }
  });
});

describe('GraphicData: defaults inside a nested object', () => {
  const store = new GraphicData(
    gdd.object({
      clock: gdd.object({
        start: gdd.number({ default: 0 }),
        stop: gdd.number({ default: 0 }),
      }),
      team: gdd.object({
        name: gdd.singleLine({ default: 'Home' }),
        colors: gdd.object({
          main: gdd.colorRRGGBB({ default: '#ffffff' }),
          accent: gdd.colorRRGGBB({ default: '#000000' }),
        }),
        // Required, with no default.
        code: gdd.singleLine(),
      }),
      rows: gdd.list(
        gdd.object({
          label: gdd.singleLine({ default: '' }),
          value: gdd.number({ default: 0 }),
        }),
        { default: [{ label: 'A', value: 1 }] }
      ),
    })
  );
  const before = {
    clock: { start: 3, stop: 4 },
    team: {
      name: 'Away',
      colors: { main: '#ff0000', accent: '#00ff00' },
      code: 'AWY',
    },
    rows: [{ label: 'A', value: 1 }],
  };

  test('a nested object takes the defaults for what it leaves out', () => {
    const { data, problems } = store.merge(before, { clock: { stop: 5 } });
    expect(problems).toEqual([]);
    // Not merged with the clock before: the given object replaces it.
    expect(data.clock).toEqual({ start: 0, stop: 5 });
  });

  test('two levels deep, and never over a given value', () => {
    const { data, problems } = store.merge(before, {
      team: { colors: { accent: '#123456' }, code: 'HOM' },
    });
    expect(problems).toEqual([]);
    expect(data.team).toEqual({
      name: 'Home',
      colors: { main: '#ffffff', accent: '#123456' },
      code: 'HOM',
    });
    // A required nested object left out is made of its defaults.
    const left = store.merge(before, { team: { code: 'HOM' } });
    expect(left.problems).toEqual([]);
    expect(left.data.team).toEqual({
      name: 'Home',
      colors: { main: '#ffffff', accent: '#000000' },
      code: 'HOM',
    });
  });

  test("what a nested object leaves out comes from the object's default first", () => {
    const whole = new GraphicData(
      gdd.object({
        clock: gdd.object(
          {
            start: gdd.number(),
            label: gdd.singleLine({ default: 'own' }),
            note: Type.Optional(gdd.singleLine({ default: 'n' })),
            span: gdd.object(
              { from: gdd.number(), to: gdd.number() },
              { default: { from: 10, to: 20 } }
            ),
          },
          { default: { start: 1, label: 'whole', span: { from: 3, to: 4 } } }
        ),
      })
    );
    // Left out: the object's default, with what it leaves out filled in.
    expect(whole.defaults.clock).toEqual({
      start: 1,
      label: 'whole',
      note: 'n',
      span: { from: 3, to: 4 },
    });
    // Given in part: the same values for what it leaves out.
    const { data, problems } = whole.merge(whole.defaults, {
      clock: { start: 2, span: { to: 9 } },
    });
    expect(problems).toEqual([]);
    expect(data.clock).toEqual({
      start: 2,
      label: 'whole',
      note: 'n',
      span: { from: 3, to: 9 },
    });
  });

  test('every enclosing default is a fallback, value by value', () => {
    const deep = new GraphicData(
      gdd.object({
        a: gdd.object(
          {
            b: gdd.object(
              {
                c: gdd.number({ default: 1 }),
                d: gdd.number({ default: 2 }),
              },
              { default: { c: 5, d: 6 } }
            ),
          },
          { default: { b: { c: 7 } } }
        ),
      })
    );
    // Left out, given empty, given with an empty b: the same.
    expect(deep.defaults.a).toEqual({ b: { c: 7, d: 6 } });
    for (const given of [{ a: {} }, { a: { b: {} } }]) {
      const { data, problems } = deep.merge(deep.defaults, given);
      expect(problems).toEqual([]);
      expect(data.a).toEqual({ b: { c: 7, d: 6 } });
    }
    // A root default for a field, and the field's own default under it.
    const rooted = new GraphicData(
      gdd.object(
        {
          clock: gdd.object(
            { start: gdd.number(), stop: gdd.number() },
            { default: { start: 7, stop: 8 } }
          ),
        },
        { default: { clock: { start: 1 } } }
      )
    );
    expect(rooted.defaults.clock).toEqual({ start: 1, stop: 8 });
    const { data, problems } = rooted.merge(rooted.defaults, { clock: {} });
    expect(problems).toEqual([]);
    expect(data.clock).toEqual({ start: 1, stop: 8 });
  });

  test("the root object's default fills in a field given in part", () => {
    const rooted = new GraphicData(
      gdd.object(
        { clock: gdd.object({ start: gdd.number(), stop: gdd.number() }) },
        { default: { clock: { start: 1, stop: 2 } } }
      )
    );
    const { data, problems } = rooted.merge(rooted.defaults, {
      clock: { stop: 5 },
    });
    expect(problems).toEqual([]);
    expect(data.clock).toEqual({ start: 1, stop: 5 });
  });

  test('a root default of {} gives the defaults no root default gives', () => {
    const team = gdd.object({ code: gdd.singleLine() });
    const rooted = new GraphicData(gdd.object({ team }, { default: {} }));
    const plain = new GraphicData(gdd.object({ team }));
    expect(rooted.defaults).toEqual({ team: { code: '' } });
    expect(rooted.defaults).toEqual(plain.defaults);
    // A given object still gets declared defaults only.
    const { data, problems } = rooted.merge(rooted.defaults, { team: {} });
    expect(problems).toEqual(['team.code is required, kept {"code":""}']);
    expect(data).toEqual(rooted.defaults);
  });

  test('an optional nested object left out stays out', () => {
    const optional = new GraphicData(
      gdd.object({
        logo: Type.Optional(gdd.object({ size: gdd.number({ default: 1 }) })),
        clock: gdd.object({ stop: gdd.number({ default: 0 }) }),
      })
    );
    const { data, problems } = optional.merge(optional.defaults, {
      clock: {},
    });
    expect(problems).toEqual([]);
    expect(data).toEqual({ clock: { stop: 0 } });
  });

  test('a required nested property with no default is still refused', () => {
    const { data, problems } = store.merge(before, { team: { name: 'X' } });
    expect(problems).toEqual([
      `team.code is required, kept ${JSON.stringify(before.team)}`,
    ]);
    expect(data.team).toEqual(before.team);
  });

  test('null inside a nested object is a given value, not a reset', () => {
    const { data, problems } = store.merge(before, {
      clock: { start: null, stop: 1 },
    });
    expect(problems).toEqual([
      `clock.start must be number, kept ${JSON.stringify(before.clock)}`,
    ]);
    expect(data.clock).toEqual(before.clock);
  });

  test('strings are converted inside a nested object and in list items', () => {
    const { data, problems } = store.merge(before, {
      clock: { start: '1', stop: '2.5' },
      rows: [{ label: 'B', value: '7' }],
    });
    expect(problems).toEqual([]);
    expect(data.clock).toEqual({ start: 1, stop: 2.5 });
    expect(data.rows).toEqual([{ label: 'B', value: 7 }]);
  });

  test('arrays are left as they are: items are not filled in nor merged', () => {
    const { data, problems } = store.merge(before, {
      rows: [{ label: 'B', value: 2 }],
    });
    expect(problems).toEqual([]);
    expect(data.rows).toEqual([{ label: 'B', value: 2 }]);
    // An item that leaves a field out is refused, as before.
    const partial = store.merge(before, { rows: [{ label: 'C' }] });
    expect(partial.problems).toEqual([
      `rows[0].value is required, kept ${JSON.stringify(before.rows)}`,
    ]);
    expect(partial.data.rows).toEqual(before.rows);
  });
});

describe('GraphicData: at least one of two fields', () => {
  const nameOrTitle = gdd.object(
    {
      name: gdd.singleLine({ default: 'Name' }),
      title: gdd.singleLine({ default: '' }),
    },
    {
      anyOf: [
        { required: ['name'], properties: { name: { minLength: 1 } } },
        { required: ['title'], properties: { title: { minLength: 1 } } },
      ],
    }
  );
  const store = new GraphicData(nameOrTitle);

  test('either one filled in is taken', () => {
    const title = store.merge(store.defaults, { name: '', title: 'T' });
    expect(title.problems).toEqual([]);
    expect(title.data).toEqual({ name: '', title: 'T' });
  });

  test('neither filled in keeps the data before', () => {
    const { data, problems } = store.merge(store.defaults, { name: '' });
    expect(problems).toEqual([
      'data matches none of the alternatives (name must be at least 1 characters; title must be at least 1 characters), kept the data before',
    ]);
    expect(data).toEqual(store.defaults);
  });

  test('a payload with neither filled in is refused', () => {
    const payloads = new PayloadChecker([
      { id: 'set', name: 'Set', schema: nameOrTitle },
    ]);
    expect(() => payloads.check('set', { name: '' })).toThrow(
      new UnsupportedError(
        'payload matches none of the alternatives (payload.name must be at least 1 characters; payload.title must be at least 1 characters)'
      )
    );
    expect(payloads.check('set', { name: '', title: 'T' })).toEqual({
      name: '',
      title: 'T',
    });
  });
});

describe('GraphicData: one of two optional fields', () => {
  const nameOrTitle = gdd.object(
    {
      name: Type.Optional(gdd.singleLine()),
      title: Type.Optional(gdd.singleLine()),
    },
    { anyOf: [{ required: ['name'] }, { required: ['title'] }] }
  );
  const store = new GraphicData(nameOrTitle);

  test('clearing the one given names the fields at the data', () => {
    const { data, problems } = store.merge({ name: 'N' }, { name: null });
    expect(problems).toEqual([
      'data needs name or title, kept the data before',
    ]);
    expect(data).toEqual({ name: 'N' });
  });

  test('a payload with neither names the fields at the payload', () => {
    const payloads = new PayloadChecker([
      { id: 'set', name: 'Set', schema: nameOrTitle },
    ]);
    expect(() => payloads.check('set', {})).toThrow(
      new UnsupportedError('payload needs name or title')
    );
  });
});

describe('PayloadChecker', () => {
  const payloads = new PayloadChecker([
    { id: 'flash', name: 'Flash', schema: null },
    { id: 'blink', name: 'Blink' },
    {
      id: 'celebrate',
      name: 'Celebrate',
      schema: gdd.object({
        team: gdd.select(['home', 'away'], { default: 'home' }),
        times: gdd.integer({ default: 1, minimum: 1 }),
      }),
    },
  ]);

  /** The UnsupportedError check() throws, or a failed test. */
  const refusal = (id: string, payload: unknown): UnsupportedError => {
    try {
      payloads.check(id, payload);
    } catch (error) {
      expect(error).toBeInstanceOf(UnsupportedError);
      return error as UnsupportedError;
    }
    throw new Error(`${id}: ${JSON.stringify(payload)} was not refused`);
  };

  test('an unknown action is refused with 400', () => {
    const error = refusal('nope', null);
    expect(error.message).toBe('No custom action "nope"');
    expect(error.statusCode).toBe(400);
    // Own ids only, as the actions are a list: no Object method matches.
    expect(refusal('toString', null).message).toBe(
      'No custom action "toString"'
    );
  });

  test('an action without a schema gets the payload as given', () => {
    const given = { anything: [1, 2] };
    expect(payloads.check('flash', given)).toBe(given);
    expect(payloads.check('blink', 'text')).toBe('text');
    expect(payloads.check('flash', undefined)).toBeUndefined();
  });

  test('a missing payload gets the defaults', () => {
    expect(payloads.check('celebrate', undefined)).toEqual({
      team: 'home',
      times: 1,
    });
    expect(payloads.check('celebrate', null)).toEqual({
      team: 'home',
      times: 1,
    });
  });

  test('a partial payload is filled in from the defaults', () => {
    expect(payloads.check('celebrate', { team: 'away' })).toEqual({
      team: 'away',
      times: 1,
    });
    // Undefined is absent, as it is once sent as JSON.
    expect(payloads.check('celebrate', { times: undefined })).toEqual({
      team: 'home',
      times: 1,
    });
  });

  test('a nested object in a payload is filled in from its defaults', () => {
    const nested = new PayloadChecker([
      {
        id: 'goal',
        name: 'Goal',
        schema: gdd.object({
          clock: gdd.object({
            start: gdd.number({ default: 0 }),
            stop: gdd.number({ default: 0 }),
          }),
        }),
      },
    ]);
    expect(nested.check('goal', { clock: { stop: 5 } })).toEqual({
      clock: { start: 0, stop: 5 },
    });
  });

  test('a payload that is not an object is refused, not replaced', () => {
    for (const payload of ['away', 3, true, ['away']]) {
      const error = refusal('celebrate', payload);
      expect(error.message).toBe('payload must be an object');
      expect(error.statusCode).toBe(400);
    }
  });

  test('strings are converted as data fields are', () => {
    expect(payloads.check('celebrate', { times: '3' })).toEqual({
      team: 'home',
      times: 3,
    });
  });

  test('a value is converted as JSON carries it: toJSON() first', () => {
    const value = { toJSON: () => '3' };
    expect(payloads.check('celebrate', { times: value })).toEqual({
      team: 'home',
      times: 3,
    });
  });

  test('a payload field only additionalProperties covers is converted', () => {
    const open = new PayloadChecker([
      {
        id: 'scores',
        name: 'Scores',
        schema: Type.Object({}, { additionalProperties: Type.Integer() }),
      },
    ]);
    expect(open.check('scores', { home: '2', away: '1' })).toEqual({
      home: 2,
      away: 1,
    });
  });

  test('strings are converted inside a payload field too', () => {
    const nested = new PayloadChecker([
      {
        id: 'goal',
        name: 'Goal',
        schema: gdd.object({
          clock: gdd.object({ stop: gdd.number({ default: 0 }) }),
          minutes: gdd.list(gdd.integer(), { default: [] }),
        }),
      },
    ]);
    expect(
      nested.check('goal', { clock: { stop: '5' }, minutes: ['12', '90'] })
    ).toEqual({ clock: { stop: 5 }, minutes: [12, 90] });
  });

  test('an invalid payload is refused with what is wrong', () => {
    const error = refusal('celebrate', { team: 'nobody' });
    expect(error.message).toMatch(/^payload\.team must be one of/);
    expect(error.statusCode).toBe(400);
    expect(refusal('celebrate', { times: 0 }).message).toMatch(
      /^payload\.times /
    );
  });

  test('the payload is a JSON copy, which the caller cannot change', () => {
    const given = { team: 'away' };
    const checked = payloads.check('celebrate', given) as { team: string };
    expect(checked).not.toBe(given);
    given.team = 'home';
    expect(checked.team).toBe('away');
    expect(refusal('celebrate', { times: 2n }).message).toBe(
      'payload is not JSON'
    );
  });
});
