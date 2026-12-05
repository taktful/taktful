// @vitest-environment happy-dom
import { gdd, Type } from '@taktful/schema';
import { describe, expect, it, vi } from 'vitest';
import { buildForm, type ObjectSchema } from '../../src/harness/form.ts';

const form = (
  schema: unknown,
  values: Record<string, unknown> = {},
  onChange = () => {},
  idPrefix?: string
) => {
  const built = buildForm(schema as ObjectSchema, values, onChange, idPrefix);
  document.body.replaceChildren(built.element);
  return built;
};
const control = <T extends HTMLElement>(
  key: string,
  selector = 'input, select, textarea'
) =>
  [...document.querySelectorAll<HTMLElement>('.field')]
    .find((row) => row.dataset.key === key)!
    .querySelector<T>(selector)!;
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input'));
};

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
  rows: Type.Array(Type.String(), { default: ['a'] }),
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
  rows: ['a', 'b'],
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
      'rows',
    ]);
    const label = (key: string) =>
      rows.find((r) => r.dataset.key === key)!.querySelector('label')!;
    expect(label('name').textContent).toContain('Name');
    expect(label('bio').textContent).toContain('bio');
    expect(label('bio').querySelector('.hint')!.textContent).toBe('multi-line');
  });

  it('shows the values and reads them back typed', () => {
    const { read } = form(schema, values);
    expect(read()).toEqual(values);
    expect(
      control<HTMLSelectElement>('side').selectedOptions[0]!.textContent!.trim()
    ).toBe('Right side');
    expect(control('bio').tagName).toBe('TEXTAREA');
    expect(control('color', 'input[type="color"]')).toBeTruthy();
  });

  it('reads what is typed, and calls onChange', () => {
    const onChange = vi.fn();
    const { read } = form(schema, values, onChange);
    type(control('name'), 'Kim');
    type(control('size'), '40');
    type(control('rows'), '["x"]');
    const level = control<HTMLSelectElement>('level');
    level.value = '3';
    level.dispatchEvent(new Event('change'));
    expect(read()).toMatchObject({
      name: 'Kim',
      size: 40,
      rows: ['x'],
      level: 3,
    });
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('leaves out and marks a field that does not parse, until it does', () => {
    const { read } = form(schema, values);
    type(control('size'), '');
    type(control('rows'), '[oops');
    const data = read();
    expect(data).not.toHaveProperty('size');
    expect(data).not.toHaveProperty('rows');
    const row = (key: string) => control(key).closest('.field')!;
    expect(row('size').classList.contains('invalid')).toBe(true);
    expect(row('rows').classList.contains('invalid')).toBe(true);
    type(control('rows'), '[]');
    expect(read().rows).toEqual([]);
    expect(row('rows').classList.contains('invalid')).toBe(false);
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
    const { read } = form(odd, given);
    const data = read();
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
      'constructor',
      'Ex',
    ]);
  });

  it('starts empty for a field without a value, not with an inherited one', () => {
    const { read } = form(gdd.object({ constructor: gdd.singleLine({}) }), {});
    expect(read()).toEqual({ constructor: '' });
  });

  it('leaves out a JSON field with no value and no default, until something is written; a null written is sent (issue 1, item 112)', () => {
    const { read } = form(
      gdd.object({
        // Optional, as an optional field gets no value from createDefault().
        picture: Type.Optional(gdd.object({ url: gdd.imagePath() })),
        source: Type.Optional(gdd.list(gdd.singleLine())),
        title: gdd.singleLine({ default: 'T' }),
      }),
      { title: 'T' }
    );
    const picture = control<HTMLTextAreaElement>('picture');
    const row = picture.closest('.field')!;
    expect(picture.value).toBe('');
    expect(control<HTMLTextAreaElement>('source').value).toBe('');
    expect(read()).toEqual({ title: 'T' });
    expect(row.classList.contains('invalid')).toBe(false);

    type(picture, 'null');
    expect(read()).toEqual({ title: 'T', picture: null });
    type(picture, '{ "url": "a.png" }');
    expect(read()).toEqual({ title: 'T', picture: { url: 'a.png' } });
    // Emptied again: left out, not an error.
    type(picture, '  \n');
    expect(read()).toEqual({ title: 'T' });
    expect(row.classList.contains('invalid')).toBe(false);
  });

  it('shows a null given as a value as null, and sends it', () => {
    const { read } = form(
      gdd.object({
        picture: Type.Optional(gdd.object({ url: gdd.imagePath() })),
      }),
      { picture: null }
    );
    expect(control<HTMLTextAreaElement>('picture').value).toBe('null');
    expect(read()).toEqual({ picture: null });
  });

  it('keeps the ids of two forms on a page apart', () => {
    const a = buildForm(schema as ObjectSchema, values, () => {}, 'data');
    const b = buildForm(schema as ObjectSchema, values, () => {}, 'action-x');
    document.body.replaceChildren(a.element, b.element);
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('data-name');
    expect(ids).toContain('action-x-name');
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
  const pick = (key: string, size: string) => {
    const el = menu(key);
    el.value = size;
    el.dispatchEvent(new Event('change'));
  };
  const at = (size: string) =>
    `${location.origin}/__taktful/placeholder/${size}.svg`;

  it('offers a menu on each field that is or holds an image-path, only', () => {
    form(pictures, defaults);
    for (const key of ['photo', 'picture', 'credits']) {
      expect(menu(key), key).toBeTruthy();
      expect(menu(key).getAttribute('aria-label')).toMatch(
        /^Placeholder picture for /
      );
    }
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
    const { read } = form(pictures, defaults, onChange);
    pick('photo', '1080x1080');
    pick('picture', '1920x1080');
    pick('credits', '800x450');
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(read()).toEqual({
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
    const { read } = form(pictures, defaults);
    pick('photo', '1080x1080');
    pick('photo', '1080x1920');
    expect(read().photo).toBe(at('1080x1920'));
  });

  it('leaves JSON that does not parse as it is', () => {
    const onChange = vi.fn();
    form(pictures, defaults, onChange);
    type(control('picture'), '{oops');
    onChange.mockClear();
    pick('picture', '1920x1080');
    expect(control<HTMLTextAreaElement>('picture').value).toBe('{oops');
    expect(onChange).not.toHaveBeenCalled();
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
  const pick = (key: string, index: number) => {
    const el = menu(key);
    el.value = String(index);
    el.dispatchEvent(new Event('change'));
  };

  it('offers a menu on each text or JSON field with examples, labelled with them', () => {
    form(withExamples);
    expect(menu('name').getAttribute('aria-label')).toBe('Example for Name');
    expect([...menu('name').options].map((o) => o.textContent?.trim())).toEqual(
      ['Example…', 'Sam', 'Alex']
    );
    expect(menu('rows').options[1]!.textContent?.trim()).toBe(
      '[{"name":"A","rank":1},{"name":"B","rank":2}]'
    );
    // A long example is cut in its label, not in what it fills.
    expect(menu('long').options[1]!.textContent?.trim()).toBe(
      `${'x'.repeat(59)}…`
    );
    // No menu without examples, nor where the form cannot write a value.
    for (const key of ['size', 'plain', 'none'])
      expect(menu(key), key).toBeNull();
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
    pick('title', 0);
    expect(control<HTMLInputElement>('title').value).toBe('"Title"');
    pick('either', 0);
    expect(control<HTMLTextAreaElement>('either').value).toBe('"Title"');
  });

  it('fills the field with the example picked, then calls onChange', () => {
    const onChange = vi.fn();
    const { read } = form(withExamples, {}, onChange);
    pick('name', 1);
    pick('rows', 0);
    pick('long', 0);
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(read()).toMatchObject({
      name: 'Alex',
      rows: [
        { name: 'A', rank: 1 },
        { name: 'B', rank: 2 },
      ],
      long: 'x'.repeat(80),
    });
    expect(control<HTMLTextAreaElement>('rows').value).toBe(
      JSON.stringify(
        [
          { name: 'A', rank: 1 },
          { name: 'B', rank: 2 },
        ],
        null,
        2
      )
    );
    // Back to its prompt, so the same example can be picked again.
    expect(menu('name').value).toBe('');
  });

  it('leaves the field alone when the prompt is picked', () => {
    const onChange = vi.fn();
    const { read } = form(withExamples, { name: 'Kim' }, onChange);
    const el = menu('name');
    el.value = '';
    el.dispatchEvent(new Event('change'));
    expect(onChange).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ name: 'Kim' });
  });
});
