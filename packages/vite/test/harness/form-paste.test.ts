// @vitest-environment happy-dom
import { gdd, Type } from '@taktful/schema';
import { describe, expect, it, vi } from 'vitest';
import { parseCells } from '../../src/harness/form/paste.ts';
import {
  parseText,
  type PropertySchema,
} from '../../src/harness/form/schema.ts';
import {
  button,
  click,
  control,
  focus,
  form,
  isShown,
  part,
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

describe('parseCells', () => {
  it.each([
    [
      'tabs and line breaks',
      'a\tb\nc\td',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    [
      'a break after the last row',
      'a\tb\r\nc\td\r\n',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    ['breaks of any kind', 'a\rb\r\nc\nd', [['a'], ['b'], ['c'], ['d']]],
    [
      'empty cells and rows',
      '\ta\t\n\n\tb\n',
      [['', 'a', ''], [''], ['', 'b']],
    ],
    ['an empty last row', 'a\n\n', [['a'], ['']]],
    ['rows of other lengths', 'a\nb\tc', [['a'], ['b', 'c']]],
    ['spaces as they are', ' a \tb ', [[' a ', 'b ']]],
    [
      'breaks and tabs in quotes',
      '"a\nb"\t"c\td"\n"e\r\nf"',
      [['a\nb', 'c\td'], ['e\r\nf']],
    ],
    ['doubled quotes in quotes', '"a ""b""\nc"\t""""', [['a "b"\nc', '"']]],
    ['an empty cell in quotes', '""\ta', [['', 'a']]],
    ['quotes in a text', 'a "b"\t5"\n"c" d', [['a "b"', '5"'], ['"c" d']]],
    ['a quote that is not closed', '"a\tb\nc"d', [['"a', 'b'], ['c"d']]],
  ])('reads %s', (_, copied, cells) => {
    expect(parseCells(copied)).toEqual(cells);
  });
});

describe('parseText', () => {
  const parse = (prop: unknown, text: string) =>
    parseText(prop as PropertySchema, text);

  it('reads numbers as they are typed', () => {
    expect(parse(gdd.number(), ' 1.5 ')).toEqual({ value: 1.5 });
    expect(parse(gdd.integer(), '1.5')).toEqual({
      error: 'not a whole number',
    });
    expect(parse(gdd.number(), ' ')).toBeUndefined();
  });

  it.each([
    ['1,5', 1.5],
    [' -0,25 ', -0.25],
    [',5', 0.5],
    ['1,5000', 1.5],
    ['1,2e3', 1200],
  ])('reads the decimal comma of %s', (text, value) => {
    expect(parse(gdd.number(), text)).toEqual({ value });
  });

  it.each([
    '1,500',
    '-1,500',
    '0,125',
    '1,500e3',
    '1,5,5',
    '1.000,5',
    '1,000.5',
    '1,',
    ',',
  ])('does not guess what %s is', (text) => {
    expect(parse(gdd.number(), text)).toEqual({ error: 'not a number' });
  });

  it('reads a whole number with a decimal comma as any other', () => {
    expect(parse(gdd.integer(), '2,0')).toEqual({ value: 2 });
    expect(parse(gdd.integer(), '2,5')).toEqual({
      error: 'not a whole number',
    });
  });

  it('reads true and false in any case, and 1 and 0', () => {
    for (const yes of ['TRUE', 'true', ' True ', '1']) {
      expect(parse(gdd.boolean(), yes)).toEqual({ value: true });
    }
    for (const no of ['FALSE', 'false', '0']) {
      expect(parse(gdd.boolean(), no)).toEqual({ value: false });
    }
    for (const other of ['maybe', 'constructor', '10']) {
      expect(parse(gdd.boolean(), other)).toEqual({
        error: 'not true or false',
      });
    }
    expect(parse(gdd.boolean(), '')).toBeUndefined();
  });

  it('reads an option by its label, else by its value', () => {
    const side = gdd.select(['l', 'r', 'x'], {
      labels: { l: 'Left', r: 'Right', x: 'l' },
    });
    expect(parse(side, 'Right ')).toEqual({ value: 'r' });
    expect(parse(side, 'r')).toEqual({ value: 'r' });
    expect(parse(side, 'l')).toEqual({ value: 'x' });
    expect(parse(side, 'Up')).toEqual({ error: 'not one of the options' });
    expect(parse(side, '')).toBeUndefined();
    expect(parse({ enum: ['', 2] }, '')).toEqual({ value: '' });
    expect(parse({ enum: ['', 2] }, '2')).toEqual({ value: 2 });
  });

  it('reads an option in any case when only one is like it', () => {
    const none = { error: 'not one of the options' };
    const role = gdd.select(['coach', 'dr'], {
      labels: { coach: 'Coach', dr: 'Doctor' },
    });
    expect(parse(role, 'COACH')).toEqual({ value: 'coach' });
    expect(parse(role, 'doctor')).toEqual({ value: 'dr' });
    expect(parse(role, 'DR')).toEqual({ value: 'dr' });
    // By a label of one and a value of another, by two labels, by two values.
    const sizes = gdd.select(['s', 'm', 'l', 'xl', 'XL'], {
      labels: { s: 'M', m: 'Mid', l: 'mid', xl: 'Wide', XL: 'Wider' },
    });
    expect(parse(sizes, 'mID')).toEqual(none);
    expect(parse(sizes, 'Xl')).toEqual(none);
    expect(
      parse(gdd.select(['a', 'B'], { labels: { a: 'b', B: 'c' } }), 'B')
    ).toEqual({ value: 'B' });
    expect(
      parse(gdd.select(['a', 'bb'], { labels: { a: 'Bb', bb: 'c' } }), 'BB')
    ).toEqual(none);
    // As it is written is before any case.
    expect(parse(sizes, 'mid')).toEqual({ value: 'l' });
    expect(parse(sizes, 'XL')).toEqual({ value: 'XL' });
  });

  it('takes any text and colour, on one line', () => {
    expect(parse(gdd.singleLine(), ' a\r\nb\nc')).toEqual({ value: ' a b c' });
    expect(parse(gdd.colorRRGGBB(), 'red')).toEqual({ value: 'red' });
    expect(parse(gdd.singleLine(), '')).toEqual({ value: '' });
  });
});

const person = gdd.object({
  name: gdd.singleLine({ label: 'Name', default: 'New' }),
  role: gdd.select(['coach', 'doctor'], {
    label: 'Role',
    labels: { coach: 'Coach', doctor: 'Doctor' },
  }),
  since: Type.Optional(gdd.integer({ label: 'Since' })),
  away: gdd.boolean({ label: 'Travels' }),
  colour: gdd.colorRRGGBB({ label: 'Colour' }),
  home: gdd.object({ town: gdd.singleLine(), no: gdd.integer() }),
  ref: Type.Optional(gdd.singleLine({ hidden: true })),
});
const schema = gdd.object({
  staff: gdd.list(person, { label: 'Staff', maxItems: 4 }),
});
const ada = {
  name: 'Ada',
  role: 'coach',
  since: 2019,
  away: true,
  colour: '#2dd17d',
  home: { town: 'Hamar', no: 1 },
};
const ben = {
  name: 'Ben',
  role: 'doctor',
  away: false,
  colour: '#ff6b6b',
  home: { town: 'Lund', no: 2 },
};
const wide = { width: () => 5000 };
const build = (staff: unknown[] = [ada, ben], onChange?: () => void) =>
  form(schema, { staff }, onChange, wide);

/** Pastes a text at `el`; whether the form took it. */
const paste = (el: HTMLElement, copied: string) => {
  el.focus();
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { getData: () => copied } });
  el.dispatchEvent(event);
  return event.defaultPrevented;
};
const cell = (path: string) => control<HTMLInputElement>(`staff/${path}`);
const lines = (...rows: string[][]) =>
  rows.map((cells) => cells.join('\t')).join('\n');

describe('cells pasted in a table', () => {
  it('fill it to the right and down, and add rows, in one change', () => {
    const onChange = vi.fn();
    const built = build([ada, ben], onChange);
    const other = row('staff/0');
    const copied = lines(
      ['Bo', 'Coach', '2020', 'TRUE'],
      ['Cy', 'doctor', '2021', 'FALSE'],
      ['Di', 'Doctor', '', '1']
    );
    expect(paste(cell('1/name'), copied)).toBe(true);
    const { staff } = sent(built) as { staff: object[] };
    expect(staff).toHaveLength(4);
    expect(staff[0]).toEqual(ada);
    expect(staff[1]).toEqual({
      ...ben,
      name: 'Bo',
      role: 'coach',
      since: 2020,
      away: true,
    });
    expect(staff.slice(2)).toMatchObject([
      { name: 'Cy', role: 'doctor', since: 2021, away: false },
      { name: 'Di', role: 'doctor', away: true },
    ]);
    expect(staff[3]).not.toHaveProperty('since');
    // The page has it too, and the rows it does not touch are as they were.
    expect(cell('2/name').value).toBe('Cy');
    expect(cell('3/away').checked).toBe(true);
    expect(row('staff/0')).toBe(other);
    expect(
      [...row('staff').querySelectorAll('tbody')].map((el) => el.dataset.key)
    ).toEqual(['0', '1', '2', '3']);
    expect(focus()).toBe(cell('3/away'));
    expect(onChange.mock.calls).toEqual([['structure']]);

    expect(status()).toBe('3 rows pasted, 2 of them new. Undo');
    button('Undo').click();
    expect(sent(built)).toEqual({ staff: [ada, ben] });
    expect(focus()).toBe(cell('1/name'));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('take the columns as shown, those of objects and hidden ones too', () => {
    const built = build();
    paste(cell('0/colour'), lines(['#000000', 'Oslo', '7', 'r1']));
    expect(sent(built).staff).toEqual([
      { ...ada, colour: '#000000', home: { town: 'Oslo', no: 7 }, ref: 'r1' },
      ben,
    ]);
    expect(focus()).toBe(cell('0/ref'));
    expect(status()).toBe('1 row pasted. Undo');
  });

  it('are left out past the last column and the last row, and said', () => {
    const built = build();
    const copied = lines(
      ['a', 'x'],
      ['b', 'x', 'y'],
      ['c'],
      ['d'],
      ['e'],
      ['', '']
    );
    paste(cell('1/ref'), copied);
    expect(sent(built).staff).toMatchObject([
      ada,
      { ref: 'a' },
      { ref: 'b' },
      { ref: 'c' },
    ]);
    expect(status()).toBe(
      '3 rows pasted, 2 of them new; left out: 2 rows (the list has at most 4), 2 columns past the last. Undo'
    );
    expect(focus()).toBe(cell('3/ref'));
  });

  it('fill the rows a list has too many of, and add none', () => {
    const built = build([ada, ben, ada, ben, ada]);
    paste(cell('3/name'), 'a\nb\nc');
    expect(sent(built).staff).toMatchObject([
      ada,
      ben,
      ada,
      { name: 'a' },
      { name: 'b' },
    ]);
    expect(status()).toContain('left out: 1 row (the list has at most 4)');
  });

  it('add no rows for the empty ones at the end', () => {
    const built = build();
    paste(cell('0/name'), `a${'\n'.repeat(1000)}`);
    expect(sent(built).staff).toEqual([
      { ...ada, name: 'a' },
      { ...ben, name: '' },
    ]);
    expect(status()).toBe('2 rows pasted. Undo');
  });

  it('that are empty empty a text, and unset the others', () => {
    const built = build();
    paste(cell('0/name'), '\t\t\t');
    const { name, role, since, away, ...rest } = ada;
    expect([name, role, since, away]).toHaveLength(4);
    expect(built.record().value.staff).toEqual([{ ...rest, name: '' }, ben]);
    // Nothing over nothing is nothing: the text is not set to an empty one.
    paste(cell('1/home/no'), '3\t');
    expect(built.record().value.staff).toMatchObject([
      {},
      { home: { town: 'Lund', no: 3 } },
    ]);
    expect(tags('staff/1/ref')).toContain('not set');
  });

  it('that are no value are kept as text at their cell', () => {
    let built = build([ada]);
    const copied = lines(
      ['Bo', 'Pilot', '20x', 'maybe', 'red'],
      ['Cy', 'Nurse', '1.5', '2', '#000000']
    );
    paste(cell('0/name'), copied);
    const why = [
      ['Row 1 · Role', 'not one of the options'],
      ['Row 1 · Since', 'not a number'],
      ['Row 1 · Travels', 'not true or false'],
      ['Row 2 · Role', 'not one of the options'],
      ['Row 2 · Since', 'not a whole number'],
      ['Row 2 · Travels', 'not true or false'],
    ];
    const check = () => {
      expect(withheld(built)[0]!.why.split(', ').sort()).toEqual(
        why.map((line) => line.join(': ')).sort()
      );
      const role = control<HTMLSelectElement>('staff/0/role');
      expect(text(role.selectedOptions[0]!)).toBe('Pilot (not allowed)');
      expect(role.getAttribute('aria-invalid')).toBe('true');
      expect(cell('0/since').value).toBe('20x');
      const away = control<HTMLSelectElement>('staff/0/away');
      expect([...away.options].map(text)).toEqual([
        'true',
        'false',
        'maybe (not allowed)',
      ]);
      expect(away.value).toBe('pending');
    };
    check();
    // A colour's control takes any text, and its problem is said.
    expect(cell('0/colour').value).toBe('red');
    expect(cell('0/colour').getAttribute('aria-invalid')).toBe('true');
    // The draft has the last values, as for a number half typed.
    expect(built.record().value.staff).toMatchObject([
      { name: 'Bo', role: 'coach', since: 2019, away: true },
      { name: 'Cy' },
    ]);
    built = reload(schema, built, wide);
    check();

    for (const i of [0, 1]) {
      const role = control<HTMLSelectElement>(`staff/${i}/role`);
      role.focus();
      pick(role, '1');
      expect(focus()).toBe(cell(`${i}/role`));
      expect(text(focus())).not.toContain('not allowed');
      pick(control(`staff/${i}/away`), '1');
      expect(cell(`${i}/away`).type).toBe('checkbox');
      type(cell(`${i}/since`), '2020');
    }
    expect(withheld(built)).toEqual([]);
    expect(sent(built).staff).toMatchObject([
      { role: 'doctor', since: 2020, away: false },
      { role: 'doctor', since: 2020, away: false },
    ]);
  });

  it('read a decimal comma and a choice in any case', () => {
    const built = build([ada, ben]);
    paste(cell('0/role'), lines(['DOCTOR', '2020,0'], ['coach', '2,020']));
    expect(built.record().value.staff).toMatchObject([
      { role: 'doctor', since: 2020 },
      { role: 'coach' },
    ]);
    expect(cell('1/since').value).toBe('2,020');
    expect(withheld(built)).toEqual([
      { name: 'Staff', why: 'Row 2 · Since: not a number' },
    ]);
  });

  it('are no JSON, and unfinished JSON is not one of them', () => {
    const json = { name: 'Staff', why: 'Row 1 · Travels: not valid JSON' };
    // Not a true or false, nor one choice: edited as JSON.
    let built = build([
      { ...ada, away: 'x' },
      { ...ben, role: ['coach'] },
    ]);
    type(cell('0/away'), 'true');
    type(cell('0/away'), 'tru');
    type(cell('1/role'), '"doctor"');
    type(cell('1/role'), '"doct');
    const check = () => {
      expect(cell('0/away').matches('textarea')).toBe(true);
      expect(cell('0/away').value).toBe('tru');
      expect(cell('1/role').matches('textarea')).toBe(true);
      expect(cell('1/role').value).toBe('"doct');
      expect(withheld(built)[0]!.why.split(', ').sort()).toEqual([
        json.why,
        'Row 2 · Role: not valid JSON',
      ]);
    };
    check();
    built = reload(schema, built, wide);
    check();
    type(cell('1/role'), '"doctor"');
    expect(withheld(built)).toEqual([json]);

    // The same text pasted over it is the cell's, also once the row has moved.
    paste(cell('0/colour'), '#111111\tOslo');
    paste(cell('0/since'), '2020\ttru');
    const isPasted = (i: number) => {
      const away = control<HTMLSelectElement>(`staff/${i}/away`);
      expect(text(away.selectedOptions[0]!)).toBe('tru (not allowed)');
      expect(withheld(built)).toEqual([
        { name: 'Staff', why: `Row ${i + 1} · Travels: not true or false` },
      ]);
    };
    isPasted(0);
    click('staff/0', 'down');
    built = reload(schema, built, wide);
    isPasted(1);
    pick(control('staff/1/away'), '0');
    expect(built.record()).toMatchObject({ pending: {}, pasted: [] });
  });

  it('take the place of text and of a value that did not fit', () => {
    const built = build([{ ...ada, since: 'x', away: 'y' }, ben]);
    type(cell('1/home/no'), '1e');
    paste(cell('0/role'), lines(['Coach', '2e', 'true']));
    expect(cell('0/since').value).toBe('2e');
    expect(cell('0/away').checked).toBe(true);
    paste(cell('1/home/town'), 'Oslo\t12');
    expect(cell('1/home/no').value).toBe('12');
    expect(withheld(built)).toEqual([
      { name: 'Staff', why: 'Row 1 · Since: not a number' },
    ]);
  });

  it('do not go in what is shown as JSON', () => {
    const cy = { ...ada, name: 'Cy', home: 3 };
    const built = build([ada, ben, cy]);
    click('staff/1', 'json');
    paste(
      cell('0/colour'),
      lines(['#111111', 'A', '5'], ['#222222', 'B', '6'], ['#333333', 'C', '7'])
    );
    expect(built.record().value.staff).toEqual([
      { ...ada, colour: '#111111', home: { town: 'A', no: 5 } },
      ben,
      { ...cy, colour: '#333333' },
    ]);
    expect(status()).toContain('left out: 5 cells shown as JSON');
    expect(focus()).toBe(cell('2/colour'));
  });

  it('leave the menu of a row open, and go in one with no object', () => {
    const { home: _, ...homeless } = ada;
    const built = build([homeless]);
    part('staff/0', 'menu').click();
    paste(cell('0/colour'), '#111111\tOslo');
    expect(isShown(part('staff/0', 'remove'))).toBe(true);
    expect(sent(built).staff).toMatchObject([
      { colour: '#111111', home: { town: 'Oslo' } },
    ]);
  });

  it('go in from any control of a cell, but not from a row’s buttons', () => {
    const built = build();
    expect(paste(cell('0/role'), 'Doctor\t1')).toBe(true);
    expect(paste(cell('0/away'), 'false\t#111111')).toBe(true);
    expect(paste(part('staff/1/colour', 'picker'), '#222222\tOslo')).toBe(true);
    expect(sent(built).staff).toMatchObject([
      { role: 'doctor', since: 1, away: false, colour: '#111111' },
      { colour: '#222222', home: { town: 'Oslo' } },
    ]);
    part('staff/0', 'menu').click();
    expect(paste(part('staff/0', 'menu'), 'a\tb')).toBe(false);
    expect(paste(part('staff/0', 'remove'), 'a\tb')).toBe(false);
  });

  it('are left to the browser when it is one text, in JSON, or in a card', () => {
    const onChange = vi.fn();
    build([ada, { ...ben, since: 'x' }], onChange);
    for (const one of ['Bo', 'Bo\r\n', '"Bo" x']) {
      expect(paste(cell('0/name'), one)).toBe(false);
    }
    expect(paste(cell('1/since'), '1\t2')).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    // One cell with a line break is not one line.
    expect(paste(cell('0/name'), '"Bo\nK"')).toBe(true);
    expect(cell('0/name').value).toBe('Bo K');
    form(schema, { staff: [ada] });
    expect(paste(cell('0/name'), 'a\tb')).toBe(false);
  });
});
