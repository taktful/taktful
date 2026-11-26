import { describe, expect, test } from 'vitest';
import { gdd, Type } from '@taktful/schema';
import { GraphicData, PayloadChecker } from '../src/data.ts';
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
    expect(one).toEqual({ data: { a: 'A' }, problems: [] });
    const two = store.merge(one.data, { b: 'B' });
    expect(two.data).toEqual({ a: 'A' });
    expect(two.problems).toEqual([
      'value must have at most 1 properties, kept the data before',
    ]);
  });

  test('null clears an optional field without a default', () => {
    const optional = Type.Object({
      name: Type.String({ default: 'A' }),
      logo: Type.Optional(Type.String()),
    });
    const store = new GraphicData(optional);
    const loaded = store.merge(store.defaults, { name: 'Sam', logo: null });
    expect(loaded).toEqual({ data: { name: 'Sam' }, problems: [] });
    const set = store.merge(loaded.data, { logo: 'a.png' });
    const cleared = store.merge(set.data, { logo: null, name: 'Kim' });
    expect(cleared).toEqual({ data: { name: 'Kim' }, problems: [] });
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
