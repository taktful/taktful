import { describe, expect, test } from 'vitest';
import {
  defineGraphic,
  descriptorModule,
  gdd,
  toManifest,
  Type,
  type ActionHandlers,
} from '../src/index.ts';
import { validateManifest } from '../src/validate.ts';

const everyType = Type.Object({
  single: gdd.singleLine({ label: 'Single', default: 'a', maxLength: 10 }),
  multi: gdd.multiLine({ default: 'a\nb' }),
  file: gdd.filePath({ extensions: ['json'], default: '' }),
  image: gdd.imagePath({ extensions: ['png'], default: '' }),
  choice: gdd.select(['one', 'two'], {
    labels: { one: 'One' },
    default: 'one',
  }),
  size: gdd.select([1, 2, 3], { default: 2 }),
  ratio: gdd.select([1.5, 2.5], { default: 1.5 }),
  many: gdd.selectMultiple(['a', 'b'], { default: ['a'] }),
  color: gdd.colorRRGGBB({ default: '#2dd17d' }),
  colorAlpha: gdd.colorRRGGBBAA({ default: '#2dd17dff' }),
  share: gdd.percentage({ default: 0.5, minimum: 0, maximum: 1 }),
  hold: gdd.durationMs({ default: 8000 }),
  plain: Type.Boolean({ default: false }),
  rows: Type.Array(Type.Object({ text: Type.String(), value: Type.Number() }), {
    default: [],
  }),
});

describe('gdd', () => {
  test('select has one string type and labels for every value', () => {
    expect(everyType.properties.choice).toEqual({
      type: 'string',
      enum: ['one', 'two'],
      default: 'one',
      gddType: 'select',
      gddOptions: { labels: { one: 'One', two: 'two' } },
    });
    expect(everyType.properties.size).toMatchObject({ type: 'integer' });
    expect(everyType.properties.ratio).toMatchObject({ type: 'number' });
  });

  test('colours use the lowercase pattern of the spec', () => {
    expect(everyType.properties.color).toMatchObject({
      type: 'string',
      pattern: '^#[0-9a-f]{6}$',
      gddType: 'color-rrggbb',
    });
  });

  test('select values named like Object members label themselves', () => {
    const select = gdd.select(['__proto__', 'constructor', 'toString']);
    // As JSON: `__proto__` as a key of an object literal sets the prototype.
    const { labels } = (select as unknown as { gddOptions: { labels: object } })
      .gddOptions;
    expect(JSON.stringify(labels)).toBe(
      '{"__proto__":"__proto__","constructor":"constructor","toString":"toString"}'
    );
  });

  test('select rejects mixed values', () => {
    expect(() => gdd.select(['a', 1] as const)).toThrow(/all strings/);
  });
});

describe('gdd.object anyOf', () => {
  const oneOfTwo = {
    anyOf: [
      { required: ['name'], properties: { name: { minLength: 1 } } },
      { required: ['title'], properties: { title: { minLength: 1 } } },
    ],
  } as const;
  const fields = {
    name: gdd.singleLine({ default: 'Name' }),
    title: gdd.singleLine({ default: '' }),
  };

  test('is written as it is given, on the data and in a nested object', () => {
    const schema = gdd.object(
      { ...fields, team: gdd.object(fields, oneOfTwo) },
      oneOfTwo
    );
    expect(schema).toMatchObject({
      anyOf: oneOfTwo.anyOf,
      properties: { team: { anyOf: oneOfTwo.anyOf } },
    });
  });

  test('the official schema accepts it, in the data and in a payload', () => {
    const graphic = defineGraphic({
      id: 'one-of-two',
      name: 'One of two',
      schema: gdd.object(
        { ...fields, team: gdd.object(fields, oneOfTwo) },
        oneOfTwo
      ),
      customActions: [
        { id: 'set', name: 'Set', schema: gdd.object(fields, oneOfTwo) },
      ],
    });
    expect(validateManifest(toManifest(graphic, { main: 'x.mjs' }))).toEqual(
      []
    );
  });

  test("names only the object's own fields", () => {
    // @ts-expect-error: no field "other"
    gdd.object(fields, { anyOf: [{ required: ['other'] }] });
    gdd.object(fields, {
      // @ts-expect-error: no field "other"
      anyOf: [{ properties: { other: { minLength: 1 } } }],
    });
    // @ts-expect-error: at least one alternative
    gdd.object(fields, { anyOf: [] });
  });
});

describe('descriptorModule', () => {
  test('keeps a field named "__proto__" a field', async () => {
    const graphic = defineGraphic({
      id: 'proto',
      name: 'Proto',
      schema: gdd.object(
        Object.fromEntries([['__proto__', gdd.singleLine({ default: 'A' })]])
      ),
    });
    const source = descriptorModule(graphic);
    const url = `data:text/javascript,${encodeURIComponent(source)}`;
    const { default: built } = (await import(/* @vite-ignore */ url)) as {
      default: { schema: { properties: object } };
    };
    expect(Object.hasOwn(built.schema.properties, '__proto__')).toBe(true);
    expect(JSON.stringify(built)).toBe(JSON.stringify(graphic));
  });
});

describe('manifest', () => {
  const graphic = defineGraphic({
    id: 'every-type',
    name: 'Every GDD type',
    schema: everyType,
    stepCount: 0,
    supportsNonRealTime: true,
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      {
        id: 'set',
        name: 'Set',
        schema: Type.Object({ value: gdd.singleLine({ default: '' }) }),
      },
    ],
    actionDurations: [{ type: 'playAction', duration: 450 }],
    vendor: { v_note: 'kept' },
  });

  test('is valid against the official schema', () => {
    const manifest = toManifest(graphic, { main: 'every-type.mjs' });
    expect(validateManifest(manifest)).toEqual([]);
    expect(manifest).toMatchObject({
      main: 'every-type.mjs',
      stepCount: 0,
      v_note: 'kept',
      renderRequirements: [
        { resolution: { width: { ideal: 1920 }, height: { ideal: 1080 } } },
      ],
    });
  });

  test('thumbnails are listed when there are any', () => {
    expect(toManifest(graphic, { main: 'x.mjs' })).not.toHaveProperty(
      'thumbnails'
    );
    const thumbnails = [
      { file: 'assets/x.png', resolution: { width: 480, height: 270 } },
    ];
    const manifest = toManifest(graphic, { main: 'x.mjs', thumbnails });
    expect(manifest.thumbnails).toEqual(thumbnails);
    expect(validateManifest(manifest)).toEqual([]);
  });

  test('invalid manifests are reported', () => {
    const manifest = toManifest(graphic, { main: 'x.mjs' });
    const broken = {
      ...manifest,
      schema: {
        type: 'object',
        properties: { a: { type: ['string', 'null'] } },
      },
    };
    expect(validateManifest(broken).length).toBeGreaterThan(0);
  });

  test('definition errors throw', () => {
    // The spec's Manifest Model refuses "/" in an id; its JSON Schema
    // does not, so the manifest validator would pass it.
    for (const id of ['a/b', 'a/../b', 'a//b', '/a', 'a/', '/']) {
      expect(() =>
        defineGraphic({ id, name: 'x', schema: Type.Object({}) })
      ).toThrow(
        /contains "\/"; the OGraf spec says .*except "\/" \(forward slash\)".*\/graphics\/\{graphicId\}/
      );
    }
    const manifest = toManifest(
      defineGraphic({ id: 'a', name: 'x', schema: Type.Object({}) }),
      { main: 'x.mjs' }
    );
    expect(validateManifest({ ...manifest, id: 'a/b' })).toEqual([]);
    // Dots alone are allowed; the build maps them to a safe file name.
    for (const id of ['.', '..', 'a..b']) {
      expect(defineGraphic({ id, name: 'x', schema: Type.Object({}) }).id).toBe(
        id
      );
    }
    expect(() =>
      defineGraphic({
        id: 'a',
        name: 'x',
        schema: Type.Object({}),
        // @ts-expect-error vendor keys need the prefix
        vendor: { note: 1 },
      })
    ).toThrow(/v_/);
  });
});

describe('typed custom actions', () => {
  test('ids and payloads are kept in the descriptor type', () => {
    const graphic = defineGraphic({
      id: 'typed',
      name: 'Typed',
      schema: gdd.object({ score: gdd.integer({ default: 0 }) }),
      customActions: [
        {
          id: 'celebrate',
          name: 'Celebrate',
          schema: gdd.object({
            team: gdd.select(['home', 'away'], { default: 'home' }),
          }),
        },
        { id: 'flash', name: 'Flash', schema: null },
      ],
    });
    type Handlers = ActionHandlers<typeof graphic, string>;
    const handlers: Handlers = {
      celebrate: (payload) => payload.team,
      flash: (payload) => String(payload),
    };
    // @ts-expect-error every action needs a handler
    const missing: Handlers = { flash: () => 'x' };
    expect(Object.keys(handlers)).toEqual(['celebrate', 'flash']);
    expect(missing).toBeDefined();
    expect(graphic.customActions[0].id).toBe('celebrate');
  });
});

describe('a descriptor derived from another', () => {
  const base = defineGraphic({
    id: 'base',
    name: 'Base',
    version: '1',
    supportsNonRealTime: true,
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
    actionDurations: [
      { type: 'playAction', duration: 500 },
      { type: 'customAction', customActionId: 'flash', duration: 200 },
    ],
    vendor: { v_team: 'news' },
  });
  const snapshot = structuredClone(base);
  const main = { main: 'graphic.mjs' };

  test('is the base with the fields it gives, in the manifest too', () => {
    const derived = defineGraphic({ ...base, id: 'derived', name: 'Derived' });
    expect(derived).toEqual({ ...base, id: 'derived', name: 'Derived' });
    expect(toManifest(derived, main)).toEqual({
      ...toManifest(base, main),
      id: 'derived',
      name: 'Derived',
    });
    expect(validateManifest(toManifest(derived, main))).toEqual([]);
    // The base is left as it was.
    expect(base).toEqual(snapshot);
  });

  test('keeps the types: the data, the custom actions, non-real time', () => {
    const derived = defineGraphic({ ...base, id: 'derived' });
    const nonRealTime: true = derived.supportsNonRealTime;
    const handlers: ActionHandlers<typeof derived, string> = {
      flash: () => 'x',
    };
    const realTime = defineGraphic({
      ...base,
      id: 'real-time',
      supportsNonRealTime: false,
    });
    const isFalse: false = realTime.supportsNonRealTime;
    expect([nonRealTime, isFalse, Object.keys(handlers)]).toEqual([
      true,
      false,
      ['flash'],
    ]);
  });

  test('is checked again by defineGraphic()', () => {
    expect(() => defineGraphic({ ...base, id: 'a/b' })).toThrow(
      /contains "\/"/
    );
    // A duration left for an action the derived graphic no longer has.
    expect(() =>
      defineGraphic({ ...base, id: 'derived', customActions: [] })
    ).toThrow(/custom action "flash", which it does not declare/);
  });

  test('shares what it does not replace, which nothing changes', () => {
    const derived = defineGraphic({ ...base, id: 'derived' });
    expect(derived.schema).toBe(base.schema);
    expect(derived.actionDurations).toBe(base.actionDurations);
    // A field of its own replaces the base's, which stays.
    const longer = defineGraphic({
      ...base,
      id: 'longer',
      actionDurations: [
        ...base.actionDurations!.filter((d) => d.type !== 'playAction'),
        { type: 'playAction', duration: 900 },
      ],
    });
    expect(longer.actionDurations).toHaveLength(2);
    expect(base).toEqual(snapshot);
  });
});

describe('defineGraphic refuses what the spec does not allow', () => {
  const schema = gdd.object({});

  test('a stepCount that is not an integer of -1 or more', () => {
    expect(() =>
      defineGraphic({ id: 'a', name: 'A', schema, stepCount: 1.5 })
    ).toThrow(/stepCount 1.5/);
    expect(() =>
      defineGraphic({ id: 'a', name: 'A', schema, stepCount: -2 })
    ).toThrow(/stepCount -2/);
  });

  test('two durations for one action', () => {
    expect(() =>
      defineGraphic({
        id: 'a',
        name: 'A',
        schema,
        actionDurations: [
          { type: 'playAction', duration: 500 },
          { type: 'playAction', duration: 600 },
        ],
      })
    ).toThrow(/two durations for playAction/);
  });

  test('a duration for a custom action it does not declare', () => {
    expect(() =>
      defineGraphic({
        id: 'a',
        name: 'A',
        schema,
        customActions: [{ id: 'flash', name: 'Flash', schema: null }],
        actionDurations: [
          { type: 'customAction', customActionId: 'flash', duration: 200 },
          { type: 'customAction', customActionId: 'pulse', duration: 200 },
        ],
      })
    ).toThrow(/custom action "pulse", which it does not declare/);
  });

  test('a number select GDD cannot label', () => {
    expect(() => gdd.select([-1, 0, 1])).toThrow(/-1 cannot be a value/);
    expect(() => gdd.select([1e-7, 1])).toThrow(/cannot be a value/);
    expect((gdd.select([0, 0.5, 1]) as { type?: string }).type).toBe('number');
  });

  test('an empty id', () => {
    expect(() => defineGraphic({ id: '', name: 'A', schema })).toThrow(
      /empty id/
    );
  });

  test('a label is written as title too, which DevTool shows', () => {
    const field = gdd.singleLine({ label: 'Name' }) as { title?: string };
    expect(field.title).toBe('Name');
    const own = gdd.singleLine({ label: 'Name', title: 'Full name' }) as {
      title?: string;
    };
    expect(own.title).toBe('Full name');
  });
});
