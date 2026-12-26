// @vitest-environment happy-dom
import { createDefault } from '@taktful/core/check';
import { gdd, Type } from '@taktful/schema';
import { describe, expect, it, vi } from 'vitest';
import {
  asRecord,
  freshRecord,
  type ChangeKind,
  type Sending,
  type SentState,
} from '../../src/harness/form.ts';
import {
  button,
  control,
  focus,
  form,
  fromRecord,
  more,
  pick,
  reload,
  row,
  sent,
  status,
  tags,
  text,
  type,
  withheld,
} from './form-page.ts';

const schema = gdd.object({
  name: gdd.singleLine({ label: 'Name', default: 'Sam', order: 2 }),
  bio: gdd.multiLine({ default: '' }),
  size: gdd.integer({ label: 'Size', default: 32, order: 1 }),
  share: gdd.percentage({ default: 0.5 }),
  on: gdd.boolean({ default: false }),
  color: gdd.colorRRGGBB({ default: '#2dd17d' }),
  side: gdd.select(['left', 'right'], {
    default: 'left',
    labels: { left: 'Left side', right: 'Right side' },
  }),
  level: gdd.select([1, 2, 3], { default: 1 }),
  extra: Type.Unknown({ default: ['a'] }),
});
const values = {
  name: 'Sam',
  bio: 'Line one\nLine two',
  size: 32,
  share: 0.5,
  on: true,
  color: '#2dd17d',
  side: 'right',
  level: 2,
  extra: ['a', 'b'],
};

describe('buildForm', () => {
  it('has a field per property, in order, labelled', () => {
    form(schema, values);
    const rows = [...document.querySelectorAll<HTMLElement>('.field')];
    // With an order first, by order; the rest as declared.
    expect(rows.map((row) => row.dataset.key)).toEqual([
      'size',
      'name',
      'bio',
      'share',
      'on',
      'color',
      'side',
      'level',
      'extra',
    ]);
    const label = (key: string) =>
      rows.find((r) => r.dataset.key === key)!.querySelector('label')!;
    expect(label('name').textContent).toContain('Name');
    expect(label('bio').textContent).toContain('bio');
    expect(tags('bio')).toBe('multi-line required');
  });

  it('shows the values and reads them back typed', () => {
    expect(sent(form(schema, values))).toEqual(values);
    expect(
      control<HTMLSelectElement>('side').selectedOptions[0]!.textContent!.trim()
    ).toBe('Right side');
    expect(control('bio').tagName).toBe('TEXTAREA');
    expect(control('color', 'input[type="color"]')).toBeTruthy();
  });

  it('reads what is typed, and calls onChange', () => {
    const onChange = vi.fn();
    const built = form(schema, values, onChange);
    type(control('name'), 'Kim');
    type(control('size'), '40');
    type(control('extra'), '["x"]');
    // An option's value is its index.
    pick(control('level'), '2');
    expect(sent(built)).toMatchObject({
      name: 'Kim',
      size: 40,
      extra: ['x'],
      level: 3,
    });
    expect(onChange.mock.calls).toEqual([
      ['typing'],
      ['typing'],
      ['typing'],
      ['structure'],
    ]);
  });

  it('leaves out and marks a field that does not parse, until it does', () => {
    const built = form(schema, values);
    type(control('size'), '4x');
    type(control('extra'), '[oops');
    expect(sent(built)).not.toHaveProperty('size');
    expect(sent(built)).not.toHaveProperty('extra');
    expect(withheld(built)).toEqual([
      { name: 'Size', why: 'not a number' },
      { name: 'extra', why: 'not valid JSON' },
    ]);
    const invalid = () =>
      ['size', 'extra'].map((key) => control(key).getAttribute('aria-invalid'));
    expect(invalid()).toEqual(['true', 'true']);
    expect(text(control('size', '.error'))).toBe('not a number');
    expect(text(document.querySelector('.held-back')!)).toBe(
      'Held back: Size (not a number), extra (not valid JSON)'
    );
    type(control('extra'), '[]');
    type(control('size'), '4');
    expect(sent(built)).toMatchObject({ size: 4, extra: [] });
    expect(invalid()).toEqual([null, null]);
    expect(document.querySelector<HTMLElement>('.held-back')!.hidden).toBe(
      true
    );
  });

  it('takes any field name, those named like Object members included', () => {
    const odd = gdd.object({
      ['__proto__']: gdd.singleLine({ default: '' }),
      constructor: gdd.singleLine({ default: '' }),
      'a"b': gdd.singleLine({ default: '' }),
      toString: gdd.select(['constructor', 'x'], { default: 'x' }),
    });
    // As parsed from JSON, where "__proto__" is a key.
    const given = JSON.parse(
      '{"__proto__":"p","constructor":"c","a\\"b":"q","toString":"constructor"}'
    ) as Record<string, unknown>;
    const built = form(odd, given);
    const data = sent(built);
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
    expect(Object.keys(data).sort()).toEqual(
      ['__proto__', 'a"b', 'constructor', 'toString'].sort()
    );
    expect(JSON.stringify(data)).toBe(
      '{"__proto__":"p","constructor":"c","a\\"b":"q","toString":"constructor"}'
    );
    // No labels given: an option named "constructor" shows its value.
    expect(
      control<HTMLSelectElement>(
        'toString'
      ).selectedOptions[0]!.textContent!.trim()
    ).toBe('constructor');
  });

  it('shows the value of an option without a label, even one named like an Object member', () => {
    // Written by hand: labels for some options only.
    form({
      properties: {
        mode: {
          type: 'string',
          enum: ['constructor', 'x'],
          gddOptions: { labels: { x: 'Ex' } },
        },
      },
    });
    const options = [...control<HTMLSelectElement>('mode').options];
    expect(options.map((o) => o.textContent!.trim())).toEqual([
      '— not set —',
      'constructor',
      'Ex',
    ]);
  });

  it('starts empty for a field without a value, not with an inherited one', () => {
    const built = form(gdd.object({ constructor: gdd.singleLine({}) }), {});
    expect(sent(built)).toEqual({});
    expect(tags('constructor')).toBe('single-line required not set');
  });

  it('gives every control a name and an id of its own, and every reference a target', () => {
    const all = {
      ...schema,
      properties: {
        ...schema.properties,
        inner: gdd.object(
          {
            text: gdd.singleLine({ description: 'A text', maxLength: 3 }),
            deep: gdd.object({ on: gdd.boolean() }),
            photo: gdd.imagePath({ examples: ['a.png'] }),
          },
          { description: 'An object' }
        ),
        gone: gdd.object({ x: gdd.integer() }),
        cards: gdd.list(
          gdd.object(
            { photo: gdd.imagePath(), goals: gdd.list(gdd.integer()) },
            { description: 'A row' }
          ),
          { description: 'A list', examples: [[]], maxItems: 1 }
        ),
        marks: gdd.selectMultiple(['a', 'b'], { description: 'Marks' }),
        none: gdd.list(gdd.singleLine(), { examples: [['a']] }),
      },
    };
    const value = {
      ...values,
      inner: { text: 'x', deep: {} },
      side: 'up',
      cards: [{ goals: [1, 2] }, null],
      marks: ['a'],
    };
    const a = form(all, value);
    const b = form(all, value, undefined, { kind: 'payload' });
    document.body.replaceChildren(a.element, b.element);
    button('JSON of gone')?.click();
    button('JSON of deep').click();

    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const el of document.querySelectorAll('label')) {
      // By its id, or around it.
      if (el.htmlFor || !el.querySelector('input')) {
        expect(ids).toContain(el.htmlFor);
      }
    }
    for (const el of document.querySelectorAll(
      '[aria-describedby], [aria-labelledby]'
    )) {
      for (const name of ['aria-describedby', 'aria-labelledby']) {
        const refs = el.getAttribute(name);
        if (refs === null) continue;
        for (const id of refs.split(' ')) {
          expect(ids, `${el.outerHTML.slice(0, 80)} ${name}`).toContain(id);
        }
      }
    }
    const controls = document.querySelectorAll<HTMLElement>(
      'input, select, textarea, button'
    );
    expect(controls.length).toBeGreaterThan(40);
    for (const el of controls) {
      const label = el.id
        ? document.querySelector(`label[for="${el.id}"]`)
        : el.closest('label');
      const name =
        el.getAttribute('aria-label') ??
        (label ? label.textContent : undefined) ??
        (el.tagName === 'BUTTON' ? el.textContent : '');
      expect(name!.trim(), el.outerHTML.slice(0, 120)).not.toBe('');
    }
  });
});

const presence = gdd.object({
  text: Type.Optional(gdd.singleLine()),
  color: Type.Optional(gdd.colorRRGGBB()),
  size: Type.Optional(gdd.integer()),
  side: Type.Optional(gdd.select(['', 'left'])),
  on: Type.Optional(gdd.boolean()),
  rows: Type.Optional(gdd.list(gdd.singleLine({ default: 'new' }))),
  any: Type.Optional(Type.Unknown()),
  marks: Type.Optional(gdd.selectMultiple(['b', 'a'])),
  box: Type.Optional(gdd.object({ x: gdd.integer({ default: 3 }) })),
});
const nested = gdd.object({ in: presence });
const inRows = gdd.object({ in: gdd.list(presence) });

describe.each([
  ['at the top level', presence, '', (v: object) => v],
  ['in an object', nested, 'in/', (v: object) => ({ in: v })],
  ['in a row', inRows, 'in/0/', (v: object) => ({ in: [v] })],
])('presence %s', (_, schema, at, wrap) => {
  const start = (value: object = {}, onChange?: (k: ChangeKind) => void) =>
    form(schema, wrap(value) as Record<string, unknown>, onChange);
  const isUnset = (key: string) => tags(`${at}${key}`).includes('not set');
  const unset = (key: string) =>
    control<HTMLButtonElement>(`${at}${key}`, '[data-part="unset"]');

  it('shows what is not set, and sends none of it', () => {
    const built = start();
    for (const key of Object.keys(presence.properties)) {
      expect(isUnset(key), key).toBe(true);
      expect(unset(key).disabled, key).toBe(true);
    }
    expect(control<HTMLInputElement>(`${at}text`).placeholder).toBe('not set');
    expect(control<HTMLInputElement>(`${at}on`).indeterminate).toBe(true);
    expect(
      control<HTMLSelectElement>(`${at}side`).selectedOptions[0]!.textContent
    ).toContain('— not set —');
    expect(sent(built)).toEqual(wrap({}));
  });

  it('text: emptied is an empty text; ⊘ unsets', () => {
    const built = start({ text: 'a' });
    type(control(`${at}text`), '');
    expect(sent(built)).toEqual(wrap({ text: '' }));
    expect(isUnset('text')).toBe(false);
    expect(control<HTMLInputElement>(`${at}text`).placeholder).toBe('');
    unset('text').click();
    expect(sent(built)).toEqual(wrap({}));
    expect(isUnset('text')).toBe(true);
    // Set straight to empty, without a value on the way.
    pick(more(`${at}text`), '""');
    expect(sent(built)).toEqual(wrap({ text: '' }));
  });

  it('number: emptied is unset, and what is not a number yet is held back', () => {
    const built = start({ size: 3 });
    type(control(`${at}size`), '');
    expect(sent(built)).toEqual(wrap({}));
    expect(isUnset('size')).toBe(true);
    type(control(`${at}size`), '1e');
    expect(sent(built)).toEqual({});
    expect(unset('size').disabled).toBe(false);
    unset('size').click();
    expect(sent(built)).toEqual(wrap({}));
    type(control(`${at}size`), '1e3');
    expect(sent(built)).toEqual(wrap({ size: 1000 }));
    type(control(`${at}size`), '1.5');
    expect(withheld(built)[0]!.why).toContain('not a whole number');
  });

  it("select: '— not set —' is not the empty option", () => {
    const built = start({ side: 'left' });
    const select = control<HTMLSelectElement>(`${at}side`);
    pick(select, '0');
    expect(sent(built)).toEqual(wrap({ side: '' }));
    pick(select, 'unset');
    expect(sent(built)).toEqual(wrap({}));
  });

  it('true/false: ⊘ unsets, and false can be set at once', () => {
    const built = start({ on: true });
    unset('on').click();
    expect(sent(built)).toEqual(wrap({}));
    pick(more(`${at}on`), 'false');
    expect(sent(built)).toEqual(wrap({ on: false }));
    expect(control<HTMLInputElement>(`${at}on`).indeterminate).toBe(false);
  });

  it('JSON: emptied is unset, not an error', () => {
    const built = start({ any: [] });
    type(control(`${at}any`), '  \n');
    expect(sent(built)).toEqual(wrap({}));
    expect(control(`${at}any`).getAttribute('aria-invalid')).toBeNull();
    type(control(`${at}any`), '["a"]');
    expect(sent(built)).toEqual(wrap({ any: ['a'] }));
  });

  it('list: empty is not unset; Add row makes one with its first row', () => {
    const built = start();
    button('Add a row to rows').click();
    expect(sent(built)).toEqual(wrap({ rows: ['new'] }));
    control<HTMLButtonElement>(`${at}rows/0`, '[data-part="remove"]').click();
    expect(sent(built)).toEqual(wrap({ rows: [] }));
    expect(isUnset('rows')).toBe(false);
    unset('rows').click();
    expect(sent(built)).toEqual(wrap({}));
    expect(isUnset('rows')).toBe(true);
    pick(more(`${at}rows`), '[]');
    expect(sent(built)).toEqual(wrap({ rows: [] }));
  });

  it('any of the options: none is not unset', () => {
    const built = start();
    const boxes = () => [
      ...row(`${at}marks`).querySelectorAll<HTMLInputElement>('input'),
    ];
    boxes()[0]!.click();
    expect(sent(built)).toEqual(wrap({ marks: ['b'] }));
    boxes()[0]!.click();
    expect(sent(built)).toEqual(wrap({ marks: [] }));
    expect(isUnset('marks')).toBe(false);
    unset('marks').click();
    expect(sent(built)).toEqual(wrap({}));
  });

  it('object: Set fills in its defaults, ⊘ takes it out', () => {
    const onChange = vi.fn();
    const built = start({}, onChange);
    button('Set box').click();
    expect(sent(built)).toEqual(wrap({ box: { x: 3 } }));
    unset('box').click();
    expect(sent(built)).toEqual(wrap({}));
    expect(onChange.mock.calls).toEqual([['structure'], ['structure']]);
  });
});

describe('fields', () => {
  it('has no ⊘ for a required field below the top level, and leaves it as it is', () => {
    const nest = gdd.object({
      in: gdd.object({ text: gdd.singleLine(), side: gdd.select(['a']) }),
    });
    const built = form(nest, { in: {} });
    expect(control('in', ':scope > .head [data-part="unset"]')).toBeTruthy();
    expect(control('in/text', '[data-part="unset"]')).toBeNull();
    expect(tags('in/text')).toBe('not set');
    const unsetOption = control<HTMLSelectElement>('in/side').options[0]!;
    expect(unsetOption.disabled).toBe(true);
    expect(sent(built)).toEqual({ in: {} });
  });

  it('says "required" of a field of the data, and still unsets it', () => {
    const data = gdd.object({
      team: gdd.singleLine({ default: 'a' }),
      side: Type.Optional(gdd.singleLine()),
      in: gdd.object({ size: gdd.integer({ default: 1 }) }),
    });
    const built = form(data, { team: 'b', in: { size: 2 } });
    expect(tags('team')).toBe('single-line required');
    expect(tags('side')).toBe('single-line not set');
    expect(text(control('in', ':scope > .head .tags'))).toBe('required');
    expect(tags('in/size')).toBe('');
    control<HTMLButtonElement>('team', '[data-part="unset"]').click();
    expect(tags('team')).toBe('single-line required not set');
    // Said, not enforced: neither filled in nor stopped by the browser.
    expect(sent(built)).toEqual({ in: { size: 2 } });
    expect(withheld(built)).toEqual([]);
    expect(document.querySelector('[required], [aria-required]')).toBeNull();
    // A payload has no ⊘ for it, which says so.
    form(data, { team: 'b' }, undefined, { kind: 'payload' });
    expect(tags('team')).toBe('single-line');
  });

  it('has no ⊘ for a required field of a payload', () => {
    const payload = gdd.object({
      team: gdd.singleLine(),
      side: Type.Optional(gdd.singleLine()),
    });
    form(payload, { team: 'a' }, undefined, { kind: 'payload' });
    expect(control('team', '[data-part="unset"]')).toBeNull();
    expect(control('side', '[data-part="unset"]')).toBeTruthy();
    expect(document.querySelector('.views')).toBeNull();
    expect(more('team').hidden).toBe(true);
  });

  it('says the default the graphic fills in, where it does', () => {
    const defaults = gdd.object({
      name: gdd.singleLine({ default: 'Sam' }),
      side: gdd.select(['a', 'b'], { default: 'b' }),
      in: gdd.object({ size: gdd.integer({ default: 4 }) }),
    });
    const state: SentState = { held: {}, data: {}, last: new Map() };
    const built = form(defaults, { in: {} }, undefined, { state: () => state });
    const placeholder = (path: string) =>
      control<HTMLInputElement>(path).placeholder;
    expect(placeholder('name')).toBe('default: Sam');
    expect(tags('side')).toContain('not set, default: b');
    expect(placeholder('in/size')).toBe('default: 4');

    // Loaded with them: it keeps what it has.
    state.data = { name: 'Kim', in: {} };
    built.refresh();
    expect(placeholder('name')).toBe('not set');
    expect(text(row('name'))).toContain(
      'Left out: the graphic keeps its value. Send null to clear it.'
    );
    expect(text(row('side'))).not.toContain('Left out');
    expect(placeholder('in/size')).toBe('default: 4');
  });

  it('sends null from the menu, and shows it as a line', () => {
    const schema = gdd.object({
      size: gdd.integer({ default: 4 }),
      either: Type.Union([Type.String(), Type.Null()]),
    });
    const built = form(schema, { size: 1 });
    const labels = (key: string) =>
      [...more(key).options].slice(1).map((o) => o.textContent!.trim());
    expect(labels('size')).toEqual(['Send null (back to default, or cleared)']);
    expect(labels('either')).toEqual(['Send null']);
    pick(more('size'), 'null');
    pick(more('either'), 'null');
    expect(sent(built)).toEqual({ size: null, either: null });
    expect(text(row('size'))).toContain('null: back to default at each Update');
    expect(control<HTMLTextAreaElement>('either').value).toBe('null');
    button('Set size').click();
    expect(sent(built)).toEqual({ size: 4, either: null });
    expect(control<HTMLInputElement>('size').value).toBe('4');
  });

  it('shows a null below the top level, or in a payload, as JSON', () => {
    const schema = gdd.object({
      in: gdd.object({ size: gdd.integer() }),
      size: gdd.integer(),
    });
    form(schema, { in: { size: null }, size: null }, undefined, {
      kind: 'payload',
    });
    for (const path of ['in/size', 'size']) {
      expect(control<HTMLTextAreaElement>(path).value, path).toBe('null');
      expect(text(row(path)), path).toContain('Not a number: edited as JSON');
    }
  });

  it('shows an enum value that is no option as one, not allowed, and keeps it', () => {
    const schema = gdd.object({ side: gdd.select(['a', 'b']) });
    const built = form(schema, { side: 'c' });
    const select = control<HTMLSelectElement>('side');
    expect(select.selectedOptions[0]!.textContent!.trim()).toBe(
      'c (not allowed)'
    );
    expect(sent(built)).toEqual({ side: 'c' });
    pick(select, '1');
    expect(sent(built)).toEqual({ side: 'b' });
    pick(select, 'other');
    expect(sent(built)).toEqual({ side: 'c' });
  });

  it('counts the characters of a text with a maxLength, and stops none', () => {
    const schema = gdd.object({ t: gdd.singleLine({ maxLength: 3 }) });
    const built = form(schema, { t: 'ab' });
    const counter = control('t', '.counter');
    expect(counter.textContent).toBe('2 / 3');
    type(control('t'), '👍👍👍');
    expect(counter.textContent).toBe('3 / 3');
    expect(counter.classList.contains('over')).toBe(false);
    type(control('t'), 'abcd');
    expect(counter.textContent).toBe('4 / 3');
    expect(counter.classList.contains('over')).toBe(true);
    expect(sent(built)).toEqual({ t: 'abcd' });
  });

  it('keeps the alpha of a colour when another is picked', () => {
    const built = form(gdd.object({ c: gdd.colorRRGGBBAA() }), {
      c: '#11223380',
    });
    type(control('c', '[data-part="picker"]'), '#aabbcc');
    expect(sent(built)).toEqual({ c: '#aabbcc80' });
  });

  it('shows hidden fields last, tagged, and keys the schema does not have', () => {
    const schema = gdd.object({
      secret: { ...gdd.singleLine({ order: 1 }), hidden: true } as never,
      name: gdd.singleLine({ order: 2 }),
      in: gdd.object({ a: gdd.singleLine() }),
    });
    const value = {
      secret: 's',
      name: 'n',
      in: { a: 'x', b: 1 },
      old: 1,
      v_x: 2,
    };
    const built = form(schema, value);
    const rows = [...document.querySelectorAll<HTMLElement>('.field')];
    expect(rows.map((el) => el.dataset.key)).toEqual([
      'name',
      'in',
      'a',
      'secret',
    ]);
    expect(tags('secret')).toContain('hidden');
    const lines = [...document.querySelectorAll('.more-keys')].map(text);
    expect(lines).toEqual([
      '1 more key: b',
      '2 more keys: old, v_x unknown, ignored: old',
    ]);
    expect(sent(built)).toEqual(value);
  });

  it('puts an object in an object in a <details> with its first texts, and keeps it open over a reload', () => {
    const schema = gdd.object({
      a: gdd.object({
        b: gdd.object({
          name: gdd.singleLine(),
          on: gdd.boolean(),
          rank: gdd.integer(),
        }),
      }),
    });
    const built = form(schema, {
      a: { b: { name: 'Sam', on: true, rank: 2 } },
    });
    const details = control<HTMLDetailsElement>('a/b', 'details');
    expect(details.open).toBe(false);
    expect(text(details.querySelector('summary')!)).toBe('Sam · 2');
    type(control('a/b/name', '[data-part="control"]'), 'Kim');
    expect(text(details.querySelector('summary')!)).toBe('Kim · 2');
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    reload(schema, built);
    expect(control<HTMLDetailsElement>('a/b', 'details').open).toBe(true);
  });

  it('keeps a form for an object with constraints over its fields', () => {
    form(
      {
        type: 'object',
        properties: { name: { type: 'string' }, title: { type: 'string' } },
        anyOf: [{ required: ['name'] }, { required: ['title'] }],
      },
      { name: 'a' }
    );
    expect(control('name').tagName).toBe('INPUT');
  });

  it.each([
    ['an object without fields', { type: 'object', properties: {} }],
    ['a tuple', { type: 'array', items: [{ type: 'string' }] }],
    ['a union', { type: ['string', 'null'] }],
    ['no type', { anyOf: [{ type: 'string' }] }],
  ])('edits %s as JSON, and says why', (_, prop) => {
    const built = form({ properties: { x: prop } }, { x: ['a'] });
    expect(control('x').tagName).toBe('TEXTAREA');
    expect(text(row('x'))).toContain('edited as JSON');
    type(control('x'), '{"b":1}');
    expect(sent(built)).toEqual({ x: { b: 1 } });
  });

  it('shows the field again for a value that did not fit it, on request', () => {
    const built = form(gdd.object({ size: gdd.integer() }), { size: [1] });
    const back = button('Show the field size');
    expect(back.disabled).toBe(true);
    type(control('size'), '5');
    expect(back.disabled).toBe(false);
    back.click();
    expect(control('size').tagName).toBe('INPUT');
    expect(sent(built)).toEqual({ size: 5 });
  });

  describe.each(['data', 'payload'] as const)(
    'JSON that is unfinished again after it fit its field, in a %s form',
    (kind) => {
      const box = gdd.object(
        { n: gdd.integer() },
        { examples: [{ n: 1 }], default: { n: 0 } }
      );
      const both = gdd.object({ o: box, in: gdd.object({ o: box }) });
      const start = { o: [], in: { o: [] } };

      it.each([
        ['at the top level', 'o', 'o', 'not valid JSON'],
        ['in an object', 'in/o', 'in', 'o: not valid JSON'],
      ])('%s: is held back, also after a reload', (_, path, key, why) => {
        const onChange = vi.fn();
        let built = form(both, start, onChange, { kind });
        type(control(path), '{"n":7}');
        expect(withheld(built)).toEqual([]);
        type(control(path), '{"n":');
        const isHeldBack = () => {
          expect(control<HTMLTextAreaElement>(path).value).toBe('{"n":');
          expect(control(path).getAttribute('aria-invalid')).toBe('true');
          expect(text(control(path, '.error'))).toBe('not valid JSON');
          for (const apply of [false, true]) {
            expect(sent(built)).not.toHaveProperty(key);
            expect(withheld(built, apply)).toEqual([{ name: key, why }]);
          }
          // A menu does not take the text away either.
          onChange.mockClear();
          pick(control(path, 'select.example'), '0');
          expect(status()).toBe('The example was not put in o: not valid JSON');
          expect(onChange).not.toHaveBeenCalled();
          expect(control<HTMLTextAreaElement>(path).value).toBe('{"n":');
        };
        isHeldBack();

        built = fromRecord(
          both,
          asRecord(JSON.parse(JSON.stringify(built.record())))!,
          onChange,
          { kind }
        );
        isHeldBack();
        expect(text(row(path))).toContain('Unfinished JSON: edited as JSON');
        const show = control<HTMLButtonElement>(path, '[data-part="form"]');
        expect(show.disabled).toBe(true);

        type(control(path), '{"n":8}');
        expect(withheld(built)).toEqual([]);
        expect(show.disabled).toBe(false);
        show.click();
        expect(control<HTMLInputElement>(`${path}/n`).value).toBe('8');
        expect(sent(built)[key]).toEqual(
          key === 'o' ? { n: 8 } : { o: { n: 8 } }
        );
      });
    }
  );

  it('keeps the JSON editor of unfinished text whose last value was a null', () => {
    let built = form(gdd.object({ size: gdd.integer() }), { size: 'x' });
    type(control('size'), 'null');
    type(control('size'), 'nul');
    built = reload(gdd.object({ size: gdd.integer() }), built);
    expect(control<HTMLTextAreaElement>('size').value).toBe('nul');
    expect(withheld(built)).toEqual([{ name: 'size', why: 'not valid JSON' }]);
  });

  it('keeps the focus in a row it builds again', () => {
    form(presence, { text: 'a' });
    const unset = control<HTMLButtonElement>('text', '[data-part="unset"]');
    unset.focus();
    unset.click();
    // ⊘ is off now, so the control has it.
    expect(document.activeElement).toBe(control('text'));
  });
});

describe('JSON views', () => {
  const schema = gdd.object({
    in: gdd.object({
      size: gdd.integer(),
      deep: gdd.object({ size: gdd.integer() }),
    }),
    rows: gdd.list(gdd.singleLine()),
  });
  const value = { in: { size: 1, deep: { size: 2 } }, rows: ['a'] };
  const view = (path: string) =>
    control<HTMLTextAreaElement>(path, '[data-part="view"]');
  const whole = () =>
    document.querySelector<HTMLTextAreaElement>('[data-part="view"]')!;

  it('Apply puts the text in the draft; before it nothing of the field is sent', () => {
    const onChange = vi.fn();
    const built = form(schema, value, onChange);
    button('JSON of in').click();
    expect(view('in').value).toBe(JSON.stringify(value.in, null, 2));
    // Open and not edited holds nothing back.
    expect(sent(built)).toEqual(value);
    type(view('in'), '{"size":5}');
    expect(sent(built)).toEqual({ rows: ['a'] });
    expect(withheld(built)).toEqual([
      { name: 'in', why: 'JSON with edits, not applied' },
    ]);
    expect(onChange).not.toHaveBeenCalledWith('structure');
    button('Apply the JSON of in').click();
    expect(onChange).toHaveBeenLastCalledWith('structure');
    expect(sent(built)).toEqual({ in: { size: 5 }, rows: ['a'] });
    expect(control<HTMLInputElement>('in/size').value).toBe('5');
  });

  it('marks text that does not parse, and does not apply it', () => {
    const built = form(schema, value);
    button('JSON of in').click();
    type(view('in'), '{"size":');
    expect(view('in').getAttribute('aria-invalid')).toBe('true');
    expect(button('Apply the JSON of in').disabled).toBe(true);
    expect(withheld(built, true)).toEqual([
      { name: 'in', why: 'not valid JSON' },
    ]);
    expect(view('in').value).toBe('{"size":');
  });

  it('brings back what was typed below it at Cancel, also after a reload', () => {
    let built = form(schema, value);
    type(control('in/size'), '1e');
    button('JSON of in').click();
    expect(withheld(built)[0]!.why).toBe(
      'size: not a number, behind the open JSON view'
    );
    type(view('in'), '{}');
    built = reload(schema, built);
    expect(view('in').value).toBe('{}');
    button('Cancel the JSON of in').click();
    expect(control<HTMLInputElement>('in/size').value).toBe('1e');
    expect(built.record().value).toEqual(value);

    built = reload(schema, built);
    expect(control<HTMLInputElement>('in/size').value).toBe('1e');
    // The list beside it still goes.
    expect(sent(built)).toEqual({ rows: ['a'] });
  });

  it('a manual Update applies views that parse, the outer before the inner', () => {
    const built = form(schema, value);
    button('JSON of deep').click();
    type(view('in/deep'), '{"size":7}');
    expect(built.read({ apply: true })).toEqual({
      send: { in: { size: 1, deep: { size: 7 } }, rows: ['a'] },
      withheld: [],
    });
    // Still open, and Cancel goes back to what was sent.
    expect(view('in/deep').value).toBe('{"size":7}');
    type(view('in/deep'), '{"size":8}');
    button('JSON of in').click();
    type(view('in'), '{"size":9}');
    expect(built.read({ apply: true })).toEqual({
      send: { in: { size: 9 }, rows: ['a'] },
      withheld: [],
    });
    button('Cancel the JSON of in').click();
    expect(sent(built)).toEqual({ in: { size: 9 }, rows: ['a'] });
  });

  it('edits the whole; what is not an object is not sent', () => {
    const built = form(schema, value);
    const views = () =>
      ['Form', 'JSON'].map((n) => button(n).getAttribute('aria-pressed'));
    expect(views()).toEqual(['true', 'false']);
    button('JSON').click();
    expect(views()).toEqual(['false', 'true']);
    for (const wrong of ['[1]', 'null', '3']) {
      type(whole(), wrong);
      for (const apply of [true, false]) {
        expect(built.read({ apply })).toEqual({
          error: 'the data must be a JSON object',
        });
      }
      expect(button('Apply the JSON of the data').disabled).toBe(true);
    }
    type(whole(), '');
    expect(built.read({ apply: true })).toEqual({ error: 'not valid JSON' });
    type(whole(), '{"rows":[]}');
    expect(built.read({ apply: false })).toHaveProperty('error');
    // Not with edits in it.
    button('Form').click();
    expect(status()).toContain('Apply or Cancel');
    expect(built.read({ apply: true })).toEqual({
      send: { rows: [] },
      withheld: [],
    });
    button('Form').click();
    expect(tags('rows')).toBe('required 0 rows');
    expect(tags('in')).toBe('required not set');
  });

  it('gives back every JSON value as it was, in order', () => {
    const odd = JSON.parse(
      '{"z":null,"in":{"zz":{},"size":"","a":[],"__proto__":{"x":false}},"rows":[null,[],{}],"b":false}'
    ) as Record<string, unknown>;
    const built = form(schema, odd);
    button('JSON').click();
    type(whole(), ` ${whole().value}`);
    button('Apply the JSON of the data').click();
    expect(JSON.stringify(sent(built))).toBe(JSON.stringify(odd));
    button('JSON of in').click();
    type(view('in'), ` ${view('in').value}`);
    button('Apply the JSON of in').click();
    expect(JSON.stringify(sent(built))).toBe(JSON.stringify(odd));
  });

  it('copies its text', async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue();
    form(schema, value);
    button('JSON of in').click();
    button('Copy the JSON of in').click();
    await vi.waitFor(() => expect(status()).toBe('Copied'));
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(value.in, null, 2));
    writeText.mockRejectedValue(new Error('no'));
    button('Copy the JSON of in').click();
    await vi.waitFor(() => expect(status()).toContain('Not copied'));
  });
});

describe('the record', () => {
  it('keeps text that is not a value yet over a reload', () => {
    let built = form(schema, values);
    type(control('size'), '-');
    type(control('extra'), '["x"');
    built = reload(schema, built);
    expect(control<HTMLInputElement>('size').value).toBe('-');
    expect(control('size').getAttribute('aria-invalid')).toBe('true');
    expect(control<HTMLTextAreaElement>('extra').value).toBe('["x"');
    type(control('size'), '-5');
    expect(sent(built).size).toBe(-5);
  });

  it('shows what an edited schema has no place for, and holds nothing back for it', () => {
    let built = form(gdd.object({ a: gdd.integer(), b: gdd.singleLine() }), {
      a: 1,
      b: 'x',
    });
    type(control('a'), '1e');
    // `a` is gone, `b` is a number and `c` is new.
    built = reload(
      gdd.object({ b: gdd.integer(), c: gdd.singleLine({ default: 'n' }) }),
      built
    );
    expect(text(document.querySelector('.more-keys')!)).toContain(
      '1 more key: a'
    );
    expect(text(row('b'))).toContain('Not a number: edited as JSON');
    expect(control<HTMLTextAreaElement>('b').value).toBe('"x"');
    expect(tags('c')).toContain('not set');
    expect(built.read({ apply: false })).toEqual({
      send: { a: 1, b: 'x' },
      withheld: [],
    });
  });

  it('shows text that an edited schema has another field for as JSON, held back', () => {
    let built = form(gdd.object({ a: gdd.integer() }), { a: 1 });
    type(control('a'), '1e');
    built = reload(gdd.object({ a: gdd.singleLine() }), built);
    expect(control<HTMLTextAreaElement>('a').value).toBe('1e');
    expect(withheld(built)).toEqual([{ name: 'a', why: 'not valid JSON' }]);
    control<HTMLButtonElement>('a', '[data-part="unset"]').click();
    expect(control('a').tagName).toBe('INPUT');
    expect(withheld(built)).toEqual([]);
  });

  it('write() shows another, without onChange', () => {
    const onChange = vi.fn();
    const built = form(schema, values, onChange);
    type(control('size'), '1e');
    onChange.mockClear();
    built.write(freshRecord({ name: 'Kim' }));
    expect(control<HTMLInputElement>('name').value).toBe('Kim');
    expect(control<HTMLInputElement>('size').value).toBe('');
    expect(built.record()).toEqual(freshRecord({ name: 'Kim' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('load() is an edit: undone, and not over what is unfinished', () => {
    const onChange = vi.fn();
    const built = form(schema, values, onChange);
    const before = built.record();
    built.load({ name: 'Kim' }, 'A call');
    expect(control<HTMLInputElement>('name').value).toBe('Kim');
    expect(status()).toBe('A call put in the form. Undo');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('structure');
    document.querySelector<HTMLButtonElement>('[data-part="undo"]')!.click();
    expect(built.record().value).toEqual(before.value);

    type(control('size'), '1e');
    onChange.mockClear();
    built.load({ name: 'Kim' }, 'A call');
    expect(status()).toMatch(
      /^A call was not put in the form: \w+: not a number$/i
    );
    expect(control<HTMLInputElement>('size').value).toBe('1e');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('load() is an edit of what it changes: no default is the cause there', () => {
    const name = gdd.singleLine({ default: '', minLength: 1 });
    const built = form(gdd.object({ name }), { name: '' });
    const problem = () => row('name').querySelector('.problem')!.textContent;
    expect(problem()).toContain('(the default is the cause)');
    built.load({ name: 'Kim' }, 'A call');
    built.load({ name: '' }, 'A call');
    expect(problem()).toBe('must be at least 1 characters');
  });

  it('load() keeps the JSON of the whole data open, with what it put in', () => {
    const built = form(schema, values);
    const json = () =>
      document.querySelector<HTMLTextAreaElement>('[data-part="view"]');
    document.querySelector<HTMLButtonElement>('[data-part="json"]')!.click();
    const before = json()!.value;
    built.load({ name: 'Kim' }, 'A call');
    expect(JSON.parse(json()!.value)).toEqual({ name: 'Kim' });
    expect(built.record().value).toEqual({ name: 'Kim' });
    document.querySelector<HTMLButtonElement>('[data-part="undo"]')!.click();
    expect(json()!.value).toBe(before);

    // Not over an edit of it.
    type(json()!, '{ "name": "Al" }');
    built.load({ name: 'Kim' }, 'A call');
    expect(status()).toContain('A call was not put in the form');
    expect(json()!.value).toBe('{ "name": "Al" }');
  });
});

describe('marks', () => {
  const schema = gdd.object({
    a: gdd.integer({ default: 1 }),
    b: gdd.object({ c: gdd.integer({ default: 2 }) }),
  });

  it('marks what the graphic does not hold, by its last call', () => {
    const state: SentState = {
      held: { a: 1, b: { c: 2 } },
      data: {},
      last: new Map(),
    };
    const built = form(schema, { a: 1, b: {}, zz: 1 }, undefined, {
      state: () => state,
    });
    // An object it filled a default in is the same to it.
    expect(document.querySelectorAll('.mark:not([hidden])')).toHaveLength(0);
    type(control('a'), '5');
    expect(tags('a')).toContain('not sent');
    state.last = new Map([['a', { value: 5, verdict: 'in flight' }]]);
    built.refresh();
    expect(tags('a')).toContain('sending');
    state.last = new Map([['a', { value: 5, verdict: 'refused' }]]);
    built.refresh();
    expect(tags('a')).toContain('refused');
    type(control('a'), '6');
    expect(tags('a')).toContain('not sent');
    // Not loaded: nothing to compare to, and the form says so.
    state.held = undefined;
    state.note = 'The graphic isn’t loaded';
    built.refresh();
    expect(document.querySelectorAll('.mark:not([hidden])')).toHaveLength(0);
    expect(text(built.element)).toContain('The graphic isn’t loaded');
  });
});

describe('placeholder pictures', () => {
  const pictures = gdd.object({
    photo: gdd.imagePath({ label: 'Photo', default: '' }),
    picture: gdd.object(
      { url: gdd.imagePath({ default: '' }), alt: gdd.singleLine() },
      { default: { url: '', alt: 'Alt' } }
    ),
    credits: Type.Array(
      gdd.object({
        name: gdd.singleLine(),
        image: gdd.object({ url: gdd.imagePath() }),
      }),
      {
        default: [
          { name: 'A', image: { url: '' } },
          { name: 'B', image: { url: '' } },
        ],
      }
    ),
    title: gdd.singleLine({ default: 'T' }),
    rows: Type.Array(Type.String(), { default: [] }),
  });
  const defaults = {
    photo: '',
    picture: { url: '', alt: 'Alt' },
    credits: [
      { name: 'A', image: { url: '' } },
      { name: 'B', image: { url: '' } },
    ],
    title: 'T',
    rows: [],
  };
  const menu = (key: string) =>
    control<HTMLSelectElement>(key, 'select.placeholder');
  const fill = (key: string, size: string) => pick(menu(key), size);
  const at = (size: string) =>
    `${location.origin}/__taktful/placeholder/${size}.svg`;

  it('offers a menu on each field that is or holds an image-path, only', () => {
    form(pictures, defaults);
    for (const key of ['photo', 'picture', 'credits']) {
      expect(menu(key), key).toBeTruthy();
    }
    expect(menu('picture').getAttribute('aria-label')).toBe(
      'Placeholder picture for picture'
    );
    expect(menu('credits').getAttribute('aria-label')).toBe(
      'Fill all pictures of credits'
    );
    expect(menu('photo').getAttribute('aria-label')).toBe(
      'Placeholder picture for Photo'
    );
    for (const key of ['title', 'rows']) expect(menu(key), key).toBeNull();
    expect(
      [...menu('photo').options].map((o) => o.value).filter(Boolean)
    ).toEqual(['1920x1080', '1080x1080', '1080x1350', '1080x1920', '800x450']);
  });

  it('fills an image-path at the top level, in an object and in each item of an array, then calls onChange', () => {
    const onChange = vi.fn();
    const built = form(pictures, defaults, onChange);
    fill('photo', '1080x1080');
    fill('picture', '1920x1080');
    fill('credits', '800x450');
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(sent(built)).toEqual({
      ...defaults,
      photo: at('1080x1080'),
      picture: { url: at('1920x1080'), alt: 'Alt' },
      credits: [
        { name: 'A', image: { url: at('800x450') } },
        { name: 'B', image: { url: at('800x450') } },
      ],
    });
    // Back to its prompt, so the same size can be picked again.
    expect(menu('photo').value).toBe('');
    // The URL is absolute, for graphics that check for one.
    expect(at('1080x1080')).toMatch(/^http/);
  });

  it('picks again over an earlier pick', () => {
    const built = form(pictures, defaults);
    fill('photo', '1080x1080');
    fill('photo', '1080x1920');
    expect(sent(built).photo).toBe(at('1080x1920'));
  });

  it('fills an object that is not set, and has no menu for such a list', () => {
    const built = form(pictures, {});
    expect(menu('credits')).toBeNull();
    fill('picture', '800x450');
    expect(sent(built)).toEqual({ picture: { url: at('800x450') } });
  });

  it('is refused over text that does not parse, and says why', () => {
    const onChange = vi.fn();
    form(pictures, { ...defaults, credits: 'x' }, onChange);
    type(control('credits'), '{oops');
    onChange.mockClear();
    fill('credits', '1920x1080');
    expect(control<HTMLTextAreaElement>('credits').value).toBe('{oops');
    expect(onChange).not.toHaveBeenCalled();
    expect(status()).toBe('The picture was not put in credits: not valid JSON');
  });
});

describe('examples of the whole data', () => {
  const fields = {
    name: gdd.singleLine({ label: 'Name', default: 'Start' }),
    note: Type.Optional(gdd.singleLine({ label: 'Note' })),
    size: gdd.integer({ label: 'Size', default: 1, minimum: 0 }),
    box: gdd.object({ n: gdd.integer() }, { label: 'Box', default: { n: 0 } }),
  };
  const kim = { name: 'Kim', note: 'New', size: 2, box: { n: 3 } };
  const alex = { name: 'Alex', size: 4, box: { n: 5 } };
  const schema = gdd.object(fields, { examples: [kim, alex] });
  const start = { name: 'Start', note: 'Old', size: 1, box: { n: 0 } };
  const menu = () =>
    document.querySelector<HTMLSelectElement>('.views select.example')!;
  const labelsOf = (schema: unknown) => {
    form(schema);
    return [...menu().options].slice(1).map((o) => o.textContent?.trim());
  };

  it('are in a menu at the head of the data, by their first texts', () => {
    expect(labelsOf(schema)).toEqual([
      'Example 1: Kim · New · 2',
      'Example 2: Alex · 4',
    ]);
    expect(menu().getAttribute('aria-label')).toBe('Example for the data');
    expect(menu().options[0]!.textContent).toBe('Example…');
  });

  it('are named by their title, when it is the first field and tells them apart', () => {
    const titled = (examples: unknown[], order?: number) => ({
      type: 'object',
      properties: {
        name: { type: 'string', order },
        title: { type: 'string', order: 1 },
      },
      examples,
    });
    const examples = [
      { title: 'Final', name: 'Kim' },
      { title: 'Break', name: 'Kim' },
      { title: 'Break', name: 'Alex' },
      { title: '', name: 'Sam' },
      {},
    ];
    expect(labelsOf(titled(examples))).toEqual([
      'Final',
      'Example 2: Break · Kim',
      'Example 3: Break · Alex',
      'Example 4: Sam',
      'Example 5: {}',
    ]);
    // After a name, a title is what someone is.
    expect(labelsOf(titled(examples, 0))[0]).toBe('Example 1: Kim · Final');
    const long = [{ title: 'x'.repeat(80) }];
    expect(labelsOf(titled(long))).toEqual([`${'x'.repeat(59)}…`]);
  });

  it('are not offered without any, nor for a payload', () => {
    for (const examples of [undefined, []]) {
      form(gdd.object(fields, { examples }));
      expect(menu()).toBeNull();
    }
    form(schema, {}, undefined, { kind: 'payload' });
    expect(document.querySelector('select.example')).toBeNull();
  });

  it('replace all the data in one change, and Undo takes it back', () => {
    const onChange = vi.fn();
    const built = form(schema, start, onChange);
    menu().focus();
    pick(menu(), '1');
    // As it is written: the note it leaves out is not set.
    expect(sent(built)).toEqual(alex);
    expect(control<HTMLInputElement>('name').value).toBe('Alex');
    expect(control<HTMLInputElement>('box/n').value).toBe('5');
    expect(onChange.mock.calls).toEqual([['structure']]);
    expect(status()).toContain('The example put in the data');
    expect(menu().value).toBe('');
    expect(focus()).toBe(menu());

    onChange.mockClear();
    button('Undo').click();
    expect(sent(built)).toEqual(start);
    expect(onChange.mock.calls).toEqual([['structure']]);
    expect(focus()).toBe(menu());

    // The prompt is not one.
    onChange.mockClear();
    pick(menu(), '');
    expect(sent(built)).toEqual(start);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('are not changed by editing the data they were put in', () => {
    const built = form(schema, start);
    pick(menu(), '0');
    type(control('box/n'), '9');
    pick(menu(), '0');
    expect(sent(built)).toEqual(kim);
  });

  it('are refused over unfinished text and over JSON that is not applied', () => {
    const onChange = vi.fn();
    const built = form(schema, start, onChange);
    type(control('box/n'), '1e');
    onChange.mockClear();
    pick(menu(), '0');
    expect(status()).toBe(
      'The example was not put in the data: Box · n: not a number'
    );
    expect(control<HTMLInputElement>('box/n').value).toBe('1e');
    type(control('box/n'), '1');

    button('JSON of Box').click();
    type(control('box', '[data-part="view"]'), '{"n": 7}');
    onChange.mockClear();
    pick(menu(), '0');
    expect(status()).toMatch(/^The example was not put in the data: Box: /);
    expect(onChange).not.toHaveBeenCalled();
    expect(sent(built)).toMatchObject({ name: 'Start' });

    // A view with nothing typed in it has nothing to lose.
    button('Cancel the JSON of Box').click();
    button('JSON of Box').click();
    pick(menu(), '0');
    expect(sent(built)).toEqual(kim);
    expect(control<HTMLInputElement>('box/n').value).toBe('3');
  });

  it('are not offered while the data is shown as JSON', () => {
    const built = form(schema, start);
    button('JSON').click();
    expect(menu().hidden).toBe(true);
    reload(schema, built);
    expect(menu().hidden).toBe(true);
    button('Form').click();
    expect(menu().hidden).toBe(false);
  });

  it('show what is wrong with one the schema refuses, as for any value', () => {
    const wrong = { name: 'Kim', size: -1, box: 'none' };
    const built = form({ ...schema, examples: [wrong, 'Kim'] }, start);
    pick(menu(), '0');
    expect(sent(built)).toEqual(wrong);
    expect(text(control('size', '.problem'))).toBe('must be >= 0');
    expect(text(row('box'))).toContain('Not an object: edited as JSON');
    // Text cannot be the data.
    expect(menu().options[2]!.textContent).toBe('Example 2: Kim');
    pick(menu(), '1');
    expect(status()).toContain(
      'The example was not put in the data: the data must be a JSON object'
    );
    expect(sent(built)).toEqual(wrong);
  });
});

describe('examples', () => {
  const withExamples = gdd.object({
    name: gdd.singleLine({ label: 'Name', examples: ['Sam', 'Alex'] }),
    rows: gdd.list(
      gdd.object({ name: gdd.singleLine(), rank: gdd.integer() }),
      {
        label: 'Rows',
        examples: [
          [
            { name: 'A', rank: 1 },
            { name: 'B', rank: 2 },
          ],
        ],
      }
    ),
    long: gdd.multiLine({ examples: ['x'.repeat(80)] }),
    size: gdd.integer({ default: 1, examples: [3] }),
    plain: gdd.singleLine({ default: '' }),
    none: gdd.singleLine({ examples: [] }),
  });
  const menu = (key: string) =>
    control<HTMLSelectElement>(key, 'select.example');
  const fill = (key: string, index: number) => pick(menu(key), String(index));

  it('offers a menu on each field with examples, labelled with them', () => {
    form(withExamples);
    expect(menu('name').getAttribute('aria-label')).toBe('Example for Name');
    expect([...menu('name').options].map((o) => o.textContent?.trim())).toEqual(
      ['Example…', 'Sam', 'Alex']
    );
    expect(menu('rows').options[1]!.textContent?.trim()).toBe(
      'Example 1: 2 rows'
    );
    // A long example is cut in its label, not in what it fills.
    expect(menu('long').options[1]!.textContent?.trim()).toBe(
      `${'x'.repeat(59)}…`
    );
    expect(menu('size').options[1]!.textContent?.trim()).toBe('3');
    // No menu without examples.
    for (const key of ['plain', 'none']) expect(menu(key), key).toBeNull();
  });

  it('labels an example as picking it writes it in the field', () => {
    // A text field holds the text as it is, quotes and all; a JSON field
    // (here a text or null) holds JSON, so a string has its quotes there
    // and "5" is not 5.
    form(
      gdd.object({
        title: gdd.singleLine({ examples: ['"Title"', 'Title'] }),
        either: Type.Union([Type.String(), Type.Number(), Type.Null()], {
          examples: ['Title', '"Title"', '5', 5, null],
        }),
      })
    );
    const labels = (key: string) =>
      [...menu(key).options].slice(1).map((o) => o.textContent);
    expect(labels('title')).toEqual(['"Title"', 'Title']);
    expect(labels('either')).toEqual([
      '"Title"',
      '"\\"Title\\""',
      '"5"',
      '5',
      'null',
    ]);
    fill('title', 0);
    expect(control<HTMLInputElement>('title').value).toBe('"Title"');
    fill('either', 0);
    expect(control<HTMLTextAreaElement>('either').value).toBe('"Title"');
  });

  it('fills the field with the example picked, then calls onChange', () => {
    const onChange = vi.fn();
    const built = form(withExamples, {}, onChange);
    fill('name', 1);
    fill('rows', 0);
    fill('long', 0);
    fill('size', 0);
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(sent(built)).toEqual({
      size: 3,
      name: 'Alex',
      rows: [
        { name: 'A', rank: 1 },
        { name: 'B', rank: 2 },
      ],
      long: 'x'.repeat(80),
    });
    expect(control<HTMLInputElement>('rows/1/name', 'input').value).toBe('B');
    // Back to its prompt, so the same example can be picked again.
    expect(menu('name').value).toBe('');
  });

  it('leaves the field alone when the prompt is picked', () => {
    const onChange = vi.fn();
    const built = form(withExamples, { name: 'Kim' }, onChange);
    pick(menu('name'), '');
    expect(onChange).not.toHaveBeenCalled();
    expect(sent(built)).toMatchObject({ name: 'Kim' });
  });
});

describe('problems', () => {
  /** A line above Update; '' while it is hidden. */
  const line = (name: string) => {
    const el = document.querySelector<HTMLElement>(`.${name}`)!;
    return el.hidden ? '' : text(el);
  };
  const counted = () => line('counted-problems');
  const problem = (path: string) => {
    // Below its rows in a list.
    const el = row(path).querySelector<HTMLElement>(
      ':scope > .problem, :scope > .below > .problem, :scope > .fields > .below > .problem'
    )!;
    return el.hidden ? '' : text(el);
  };
  const isInvalid = (el: HTMLElement) =>
    el.getAttribute('aria-invalid') === 'true';
  const describes = (el: HTMLElement) =>
    el
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => document.getElementById(id)!)
      .filter((d) => d && !d.hidden)
      .map(text);

  const person = Type.Object({
    name: Type.String({ minLength: 1 }),
    goals: Type.Optional(Type.Integer({ minimum: 0 })),
  });

  it('are under the control of each kind, which is marked and described by them', () => {
    const strict = Type.Object({
      text: Type.String({ minLength: 2 }),
      lines: gdd.multiLine({ maxLength: 3 }),
      number: Type.Number({ minimum: 0 }),
      color: gdd.colorRRGGBB(),
      side: gdd.select(['left', 'right']),
      on: { type: 'boolean', const: true } as never,
      json: {
        type: 'object',
        additionalProperties: { type: 'number' },
        maxProperties: 1,
      } as never,
    });
    const good = {
      text: 'ab',
      lines: 'abc',
      number: 0,
      color: '#aabbcc',
      side: 'left',
      on: true,
      json: { a: 1 },
    };
    const bad = {
      text: 'a',
      lines: 'abcd',
      number: -1,
      color: '#aab',
      side: 'up',
      on: false,
      json: { a: 1, b: 'x' },
    };
    const messages = {
      text: 'must be at least 2 characters',
      lines: 'must be at most 3 characters',
      number: 'must be >= 0',
      color: 'must match ^#[0-9a-f]{6}$',
      side: 'must be one of "left", "right"',
      on: 'must be true',
      json: 'must have at most 1 properties; b must be number',
    };
    const built = form(strict, good);
    for (const key of Object.keys(good)) {
      expect(problem(key)).toBe('');
      expect(isInvalid(control(key))).toBe(false);
    }
    expect(counted()).toBe('');
    built.write(freshRecord(bad));
    for (const [key, message] of Object.entries(messages)) {
      expect(problem(key)).toBe(message);
      expect(isInvalid(control(key))).toBe(true);
      expect(describes(control(key))).toContain(message);
    }
    expect(counted()).toBe(
      '8 problems The graphic will keep its last good text, lines, number, color, side, on, json'
    );
    type(control('number'), '1');
    expect(problem('number')).toBe('');
    expect(isInvalid(control('number'))).toBe(false);
    expect(counted()).toContain('7 problems');
    // Still sent: the graphic has the last word.
    expect(sent(built)).toEqual({ ...bad, number: 1 });
  });

  it('in the JSON of a list are in its row, the first few of them', () => {
    form(Type.Object({ rows: Type.Array(person) }), {
      rows: [{}, { name: '' }, { name: 'a', goals: -1 }, 'x', 'y'],
    });
    button('JSON of rows').click();
    expect(problem('rows')).toBe(
      '[0].name is required; [1].name must be at least 1 characters; [2].goals must be >= 0; 2 problems more'
    );
    expect(counted()).toBe(
      '5 problems The graphic will keep its last good rows'
    );
  });

  it.each([
    ['update', 'The graphic will keep its last good Goals, size'],
    ['auto', 'Held back from Update on change: Goals, size'],
    ['load', 'The graphic will load without Goals, size'],
  ] as const)('have what comes of them, by label, for %s', (how, says) => {
    const least = { minimum: 0 };
    const labelled = Type.Object({
      goals: gdd.number({ ...least, label: 'Goals' }),
      size: Type.Number(least),
    });
    form(labelled, { goals: -1, size: -1 }, undefined, { how: () => how });
    expect(counted()).toBe(`2 problems ${says}`);
  });

  it('in a folded object are counted at it, and in the line above Update, which goes to the first', () => {
    const nested = Type.Object({
      first: Type.String(),
      match: Type.Object({
        home: Type.Object({ coach: person, best: person }),
      }),
    });
    const built = form(nested, {
      first: 'a',
      match: { home: { coach: { name: 'Sam' }, best: { goals: -1 } } },
    });
    const details = (path: string) =>
      control<HTMLDetailsElement>(path, 'details');
    const summary = (path: string) => text(control(path, 'summary'));
    expect(summary('match/home')).toBe('Fields 2 problems');
    expect(summary('match/home/coach')).toBe('Sam');
    expect(summary('match/home/best')).toBe('-1 2 problems');
    expect(problem('match/home/best/name')).toBe('is required');
    expect(problem('match/home/best')).toBe('');
    expect(problem('match')).toBe('');

    button('2 problems').click();
    expect(document.activeElement).toBe(control('match/home/best/name'));
    expect(details('match/home').open).toBe(true);
    expect(details('match/home/best').open).toBe(true);
    expect(details('match/home/coach').open).toBe(false);
    for (const path of ['match/home', 'match/home/best']) {
      details(path).dispatchEvent(new Event('toggle'));
    }
    expect(summary('match/home')).toBe('Fields');
    expect(built.record().open).toHaveLength(2);

    type(control('match/home/best/name'), 'Kim');
    button('1 problem').click();
    expect(document.activeElement).toBe(control('match/home/best/goals'));
  });

  it('of the object itself are at it, and those of an object not set', () => {
    const pair = {
      ...Type.Object({ a: Type.Optional(Type.String()) }),
      maxProperties: 1,
    };
    form(Type.Object({ in: Type.Object({ pair, person }) }), {
      in: { pair: { c: 1, d: 1 } },
    });
    expect(problem('in/pair')).toBe('must have at most 1 properties');
    expect(describes(row('in/pair'))).toContain(
      'must have at most 1 properties'
    );
    // The graphic fills in an object, which lacks its name.
    expect(problem('in/person')).toBe('name is required');
    for (const path of ['in/pair', 'in/person']) {
      expect(isInvalid(row(path))).toBe(true);
    }
    expect(isInvalid(row('in'))).toBe(false);
    button('2 problems').click();
    // The group, which its problem describes; its first field has none.
    expect(document.activeElement).toBe(row('in/pair'));

    const box = { ...Type.Object({ a: Type.Number() }), maxProperties: 1 };
    const built = form(Type.Object({ box }), { box: { a: 1, b: 2 } });
    expect(problem('box')).toBe('must have at most 1 properties');
    expect(isInvalid(row('box'))).toBe(true);
    expect(isInvalid(control('box/a'))).toBe(false);
    button('1 problem').click();
    expect(document.activeElement).toBe(row('box'));
    expect(describes(row('box'))).toContain('must have at most 1 properties');
    built.write(freshRecord({ box: { a: 1 } }));
    expect(isInvalid(row('box'))).toBe(false);
  });

  it('are not told of text that is not a value, nor of JSON with edits: the value is an old one', () => {
    const built = form(
      Type.Object({ size: Type.Number({ minimum: 0 }), who: person }),
      { size: -1, who: { name: 'a', goals: -2 } }
    );
    type(control('size'), '-');
    expect(text(control('size', '.error'))).toBe('not a number');
    expect(problem('size')).toBe('');
    expect(isInvalid(control('size'))).toBe(true);
    expect(counted()).toContain('1 problem');

    button('JSON of who').click();
    const view = () =>
      control<HTMLTextAreaElement>('who', '[data-part="view"]');
    expect(problem('who')).toBe('goals must be >= 0');
    expect(isInvalid(view())).toBe(true);
    button('1 problem').click();
    expect(document.activeElement).toBe(view());
    type(view(), '{"name": 1, "goals": -1}');
    expect(problem('who')).toBe('');
    expect(isInvalid(view())).toBe(false);
    expect(counted()).toBe('');
    built.read({ apply: true });
    expect(problem('who')).toBe('name must be string; goals must be >= 0');
  });

  it('are under the JSON of the whole, and a key the graphic does not know is one', () => {
    form(Type.Object({ size: Type.Number({ minimum: 0 }) }), {
      size: 1,
      old: 1,
    });
    expect(counted()).toBe('1 problem');
    button('1 problem').click();
    const { activeElement } = document;
    expect(text(activeElement as HTMLElement)).toBe(
      '1 more key: old unknown, ignored: old'
    );
    button('JSON').click();
    const view =
      document.querySelector<HTMLTextAreaElement>('[data-part="view"]')!;
    expect(describes(view)).toEqual(['old unknown, ignored']);
    (document.activeElement as HTMLElement).blur();
    button('1 problem').click();
    expect(document.activeElement).toBe(view);
    type(view, '{"size": -1}');
    expect(counted()).toBe('');
    button('Apply the JSON of the data').click();
    expect(problem('size')).toBe('must be >= 0');
  });

  it('say when the default is the cause', () => {
    form(Type.Object({ name: Type.String({ default: '', minLength: 1 }) }), {
      name: '',
    });
    expect(problem('name')).toBe(
      'must be at least 1 characters (the default is the cause)'
    );
  });

  it('say so of a value made up for a required field, until an edit', () => {
    const schema = Type.Object({ name: Type.String({ minLength: 1 }) });
    const message = 'must be at least 1 characters';
    const cause = `${message} (the default is the cause)`;
    const built = form(schema, { name: '' });
    expect(problem('name')).toBe(cause);
    built.write(freshRecord({ name: 'Kim' }));
    type(control('name'), '');
    expect(problem('name')).toBe(message);
    built.write(freshRecord({ name: '' }));
    expect(problem('name')).toBe(cause);
    // Cleared before a page reload, which keeps the edit.
    form(schema, { name: '' }, undefined, { start: { name: 'Kim' } });
    expect(problem('name')).toBe(message);
  });

  it('are not blamed on the default once the field is edited, also back to it', () => {
    const cause = ' (the default is the cause)';
    const schema = Type.Object({
      name: Type.String({ minLength: 1 }),
      club: Type.String({ default: '', minLength: 1 }),
      rank: Type.Number({ default: 0, minimum: 1 }),
      list: Type.Array(Type.String(), { minItems: 1 }),
    });
    const start = { name: '', club: '', rank: 0, list: [] };
    const short = 'must be at least 1 characters';
    let built = form(schema, start, undefined, { start });
    expect(problem('name')).toBe(short + cause);
    expect(problem('club')).toBe(short + cause);
    expect(problem('rank')).toBe(`must be >= 1${cause}`);
    expect(problem('list')).toBe(`must have at least 1 items${cause}`);
    for (const key of ['name', 'club']) {
      type(control(key), 'a');
      type(control(key), '');
      expect(problem(key)).toBe(short);
    }
    // Not a value on the way, so the draft had the 0 all the time.
    type(control('rank'), '-');
    type(control('rank'), '0');
    expect(problem('rank')).toBe('must be >= 1');
    // Another field is not edited by that.
    expect(problem('list')).toBe(`must have at least 1 items${cause}`);
    button('Add a row to list').click();
    button('Undo').click();
    expect(problem('list')).toBe(`must have at least 1 items${cause}`);
    button('Add a row to list').click();
    button('JSON of list').click();
    type(control('list', '[data-part="view"]'), '[]');
    button('Apply the JSON of list').click();
    expect(problem('list')).toBe('must have at least 1 items');

    // A page reload keeps it, and other values for the form do not.
    built = fromRecord(
      schema,
      asRecord(JSON.parse(JSON.stringify(built.record())))!,
      undefined,
      { start }
    );
    expect(problem('name')).toBe(short);
    built.write(freshRecord(start));
    expect(problem('name')).toBe(short + cause);
  });

  it('are none of a required field that nothing is made up for: it opens as JSON', () => {
    const value = { anyOf: [{ type: 'string' }, { type: 'number' }] };
    const schema = {
      type: 'object',
      properties: { value },
      required: ['value'],
    };
    const values = createDefault(schema) as Record<string, unknown>;
    expect(values).toEqual({ value: undefined });
    form(schema, values);
    expect(control('value').tagName).toBe('TEXTAREA');
    expect(control<HTMLTextAreaElement>('value').value).toBe('');
    expect(counted()).toBe('');
    form(schema, values, undefined, { kind: 'payload' });
    expect(problem('value')).toBe('is required');
    type(control('value'), '1');
    expect(problem('value')).toBe('');
  });

  it('stay with a field shown again after its JSON', () => {
    form(Type.Object({ size: Type.Number({ minimum: 0 }) }), { size: '4x' });
    type(control('size'), '-4');
    expect(problem('size')).toBe('must be >= 0');
    button('Show the field size').click();
    expect(control('size').tagName).toBe('INPUT');
    expect(problem('size')).toBe('must be >= 0');
    expect(isInvalid(control('size'))).toBe(true);
  });

  it('of the fields together are above Update, against what the graphic holds', () => {
    const rules = {
      ...Type.Object({
        x: Type.Optional(Type.Number({ minimum: 0 })),
        y: Type.Optional(Type.Number()),
      }),
      dependentRequired: { y: ['x'] },
    };
    const state = (held?: Record<string, unknown>) => () => ({
      held,
      data: held ?? {},
      last: new Map(),
    });
    form(rules, { y: 1 }, undefined, { state: state({ x: 1 }) });
    expect(line('whole')).toBe('');
    form(rules, { y: 1 }, undefined, { state: state() });
    expect(line('whole')).toBe('');
    const built = form(rules, { x: -1, y: 1 }, undefined, { state: state({}) });
    expect(line('whole')).toBe(
      'The graphic will refuse all of it: x is required with y'
    );
    expect(built.readAuto()).toEqual({ send: { y: 1 }, paused: true });
    type(control('x'), '1');
    expect(line('whole')).toBe('');
    expect(built.readAuto()).toEqual({ send: { x: 1, y: 1 }, paused: false });
    // Text that is no value is not sent, so the rest lacks it.
    type(control('x'), '1e');
    expect(line('whole')).toContain('x is required with y');

    // Paused only while something waits.
    let paused = true;
    const auto = form(rules, { y: 1 }, undefined, {
      state: state({}),
      how: () => 'auto',
      paused: () => paused,
    });
    expect(line('whole')).toContain('Update on change is paused');
    paused = false;
    auto.refresh();
    expect(line('whole')).toBe(
      'The graphic will refuse all of it: x is required with y'
    );
  });

  it('of a payload are those of all of it: its defaults included', () => {
    const payload = {
      ...Type.Object({
        team: Type.String({ minLength: 1 }),
        a: Type.Optional(Type.String()),
        b: Type.Optional(Type.String()),
      }),
      anyOf: [{ required: ['a'] }, { required: ['b'] }],
    };
    form(payload, { team: '' }, undefined, { kind: 'payload' });
    expect(problem('team')).toBe(
      'must be at least 1 characters (the default is the cause)'
    );
    expect(counted()).toBe('1 problem The graphic will refuse it');
    expect(line('whole')).toBe('The graphic will refuse it: needs a or b');
    type(control('team'), 'x');
    type(control('a'), 'x');
    expect(counted()).toBe('');
    expect(line('whole')).toBe('');
  });
});
