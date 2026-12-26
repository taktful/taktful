// @vitest-environment happy-dom
import { gdd, Type } from '@taktful/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataForm, Layout, Layouts } from '../../src/harness/form.ts';
import type { PropertySchema } from '../../src/harness/form/schema.ts';
import { columnCount, fitsTable } from '../../src/harness/form/table.ts';
import {
  alt,
  button,
  click,
  control,
  focus,
  form,
  isShown,
  layouts,
  names,
  part,
  reload,
  row,
  sent,
  status,
  tags,
  text,
  type,
  withheld,
} from './form-page.ts';

const player = gdd.object({
  name: gdd.singleLine({ label: 'Name', default: 'New', maxLength: 8 }),
  rank: gdd.integer({ default: 0, description: 'In the league' }),
  club: gdd.object(
    { name: gdd.singleLine({ label: 'Name' }), city: gdd.singleLine() },
    { label: 'Club' }
  ),
});
const team = gdd.object({
  title: gdd.singleLine({ default: '' }),
  players: gdd.list(player, { label: 'Players' }),
});
const club = (name: string) => ({ name, city: `${name} City` });
const kim = { name: 'Kim', rank: 1, club: club('N') };
const alex = { name: 'Alex', rank: 2, club: club('S') };
const sam = { name: 'Sam', rank: 3, club: club('E') };
const squad = { title: 'A', players: [kim, alex, sam] };

const isTable = (path: string) =>
  row(path).querySelector(':scope > .scroll > table') !== null;
const input = (path: string) => control<HTMLInputElement>(path);
const press = (el: Element, key: string) => {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(event);
  return event.defaultPrevented;
};

describe.each(layouts)('the rows of objects $name', ({ name, width }) => {
  const build = (value: Record<string, unknown> = squad) =>
    form(team, value, undefined, { width });

  it('are that', () => {
    build();
    expect(isTable('players')).toBe(name === 'as a table');
  });

  it('send what is typed in them', () => {
    const onChange = vi.fn();
    const built = form(team, squad, onChange, { width });
    type(input('players/1/club/name'), 'West');
    type(input('players/2/rank'), '9');
    expect(sent(built).players).toEqual([
      kim,
      { ...alex, club: { ...alex.club, name: 'West' } },
      { ...sam, rank: 9 },
    ]);
    expect(onChange.mock.calls).toEqual([['typing'], ['typing']]);
  });

  it('have buttons named by the row, also after a move', () => {
    build();
    const labels = () =>
      ['up', 'down', 'duplicate', 'remove', 'json'].map((name) =>
        part('players/1', name).getAttribute('aria-label')
      );
    const second = [
      'Move row 2 up',
      'Move row 2 down',
      'Duplicate row 2',
      'Remove row 2',
      'JSON of row 2',
    ];
    expect(labels()).toEqual(second);
    click('players/1', 'up');
    expect(labels()).toEqual(second);
    expect(part('players/0', 'up').disabled).toBe(true);
    expect(part('players/2', 'down').disabled).toBe(true);
  });

  it('keep their elements in a move, with what is half typed', () => {
    const built = build();
    const element = row('players/0');
    const cell = input('players/0/rank');
    type(cell, '1e');
    click('players/0', 'down');
    expect(row('players/1')).toBe(element);
    expect(input('players/1/rank')).toBe(cell);
    expect(withheld(built)).toEqual([
      { name: 'Players', why: 'Row 2 · rank: not a number' },
    ]);
    expect(names(built.record().value.players)).toBe('Alex Kim Sam');
    expect(input('players/0/rank').getAttribute('aria-invalid')).toBeNull();
    // On the page they are in the order of the data.
    expect(
      [...row('players').querySelectorAll('.card, .table-row')].map(
        (el) => (el as HTMLElement).dataset.key
      )
    ).toEqual(['0', '1', '2']);
  });

  it.each([1, 2])('move %s, edit, reload, repair: the same row', (by) => {
    let built = build();
    type(input('players/0/rank'), '1e');
    for (let i = 0; i < by; i++) click(`players/${i}`, 'down');
    type(input(`players/${by}/rank`), '1e+');
    type(input(`players/${by}/club/name`), 'West');
    type(input('players/0/name'), 'Alexa');
    built = reload(team, built, { width });
    expect(input(`players/${by}/rank`).value).toBe('1e+');
    type(input(`players/${by}/rank`), '1e2');
    expect(withheld(built)).toEqual([]);
    const moved = { ...kim, rank: 100, club: { ...kim.club, name: 'West' } };
    const first = { ...alex, name: 'Alexa' };
    expect(sent(built).players).toEqual(
      by === 1 ? [first, moved, sam] : [first, sam, moved]
    );
  });

  it('act where they are now, after rows above came and went', () => {
    const built = build();
    const remove = part('players/2', 'remove');
    const cell = input('players/2/club/city');
    click('players/0', 'remove');
    click('players/0', 'duplicate');
    expect(names(sent(built).players)).toBe('Alex Alex Sam');
    type(cell, 'Here');
    expect(sent(built).players).toMatchObject([
      alex,
      alex,
      { club: { city: 'Here' } },
    ]);
    remove.click();
    expect(names(sent(built).players)).toBe('Alex Alex');
  });

  it('are duplicated with nothing shared, once all of them is a value', () => {
    const built = build();
    const copy = part('players/0', 'duplicate');
    type(input('players/0/rank'), '1e');
    expect(copy.disabled).toBe(true);
    expect(copy.title).toBe(
      'Duplicate row 1: not all of it is a value (rank: not a number)'
    );
    type(input('players/0/rank'), '1');
    expect(copy.disabled).toBe(false);
    copy.click();
    expect(focus()).toBe(input('players/1/name'));
    type(input('players/1/club/name'), 'X');
    expect(sent(built).players).toEqual([
      kim,
      { ...kim, club: { ...kim.club, name: 'X' } },
      alex,
      sam,
    ]);
  });

  it('are added with their defaults, and get the focus', () => {
    const built = build();
    button('Add a row to Players').click();
    expect(sent(built).players).toMatchObject([
      kim,
      alex,
      sam,
      { name: 'New', rank: 0 },
    ]);
    expect(focus()).toBe(input('players/3/name'));
  });

  it('are removed with what is half typed, the focus on the next', () => {
    const built = build();
    type(input('players/1/rank'), '-');
    click('players/1', 'remove');
    expect(withheld(built)).toEqual([]);
    expect(names(sent(built).players)).toBe('Kim Sam');
    expect(focus()).toBe(part('players/1', 'remove'));
    // Also in a table, where the menu of that row was closed.
    expect(isShown(focus())).toBe(true);
    focus().click();
    expect(focus()).toBe(part('players/0', 'remove'));
    focus().click();
    expect(focus()).toBe(button('Add a row to Players'));
  });

  it('keep the focus on the arrow used, or on the other at the end', () => {
    build();
    const down = part('players/0', 'down');
    down.focus();
    down.click();
    expect(focus()).toBe(down);
    down.click();
    expect(down.disabled).toBe(true);
    expect(focus()).toBe(part('players/2', 'up'));
  });

  it('move with Alt and an arrow key, with the focus', () => {
    const built = build();
    const cell = input('players/0/club/name');
    cell.focus();
    expect(alt(cell, 'ArrowDown')).toBe(true);
    expect(names(sent(built).players)).toBe('Alex Kim Sam');
    expect(focus()).toBe(cell);
    alt(cell, 'ArrowUp');
    alt(cell, 'ArrowUp');
    expect(names(sent(built).players)).toBe('Kim Alex Sam');
    expect(focus()).toBe(cell);
  });

  it('keep to the limits of the list', () => {
    const limited = gdd.object({
      players: gdd.list(player, { minItems: 2, maxItems: 3 }),
    });
    form(limited, { players: [kim, alex] }, undefined, { width });
    expect(tags('players')).toContain('2 rows · 2–3');
    expect(part('players/0', 'remove').disabled).toBe(true);
    expect(part('players/0', 'duplicate').disabled).toBe(false);
    button('Add a row to players').click();
    expect(button('Add a row to players').disabled).toBe(true);
    expect(part('players/0', 'remove').disabled).toBe(false);
    expect(part('players/0', 'duplicate').title).toBe(
      'Duplicate row 1: the list has at most 3'
    );
    const built = form(limited, { players: [kim] }, undefined, { width });
    expect(sent(built)).toEqual({ players: [kim] });
    expect(text(row('players').querySelector(':scope > .problem')!)).toBe(
      'must have at least 2 items'
    );
  });

  it('have what is wrong at its field, and the way to the first', () => {
    const built = build({
      ...squad,
      players: [
        kim,
        { ...alex, club: { name: 'S' } },
        { ...sam, rank: undefined },
      ],
    });
    // Alex has no city, Sam no rank.
    button('2 problems').click();
    const city = input('players/1/club/city');
    expect(focus()).toBe(city);
    expect(city.getAttribute('aria-invalid')).toBe('true');
    expect(text(row('players/1/club/city'))).toContain('required');
    type(city, 'S City');
    expect(city.getAttribute('aria-invalid')).toBeNull();
    button('1 problem').click();
    expect(focus()).toBe(input('players/2/rank'));
    // What is no value yet is said there too.
    type(input('players/0/rank'), '1e');
    const why = row('players/0/rank').querySelector('.error:not([hidden])')!;
    expect(text(why)).toBe('not a number');
    expect(
      input('players/0/rank').getAttribute('aria-describedby')!.split(' ')
    ).toContain(why.id);
    expect(withheld(built)).toHaveLength(1);
  });

  it('come back with an undo as they were, half typed', () => {
    const built = build();
    type(input('players/0/rank'), '1e');
    const remove = part('players/0', 'remove');
    remove.focus();
    remove.click();
    expect(withheld(built)).toEqual([]);
    expect(status()).toBe('Row 1 removed. Undo');
    button('Undo').click();
    expect(input('players/0/rank').value).toBe('1e');
    expect(withheld(built)).toHaveLength(1);
    expect(focus()).toBe(part('players/0', 'remove'));
    type(input('players/0/rank'), '1');
    expect(sent(built)).toEqual(squad);
  });

  it('show one that does not fit as JSON, with the buttons of a row', () => {
    const built = build({ title: 'A', players: [null, kim] });
    expect(text(row('players/0'))).toContain('Not an object: edited as JSON');
    click('players/0', 'down');
    expect(sent(built).players).toEqual([kim, null]);
    type(control('players/1'), JSON.stringify(sam));
    expect(sent(built).players).toEqual([kim, sam]);
    click('players/1', 'remove');
    expect(sent(built).players).toEqual([kim]);
  });
});

const wide = { width: () => 5000 };

describe('a list that can be a table', () => {
  const count = (items: unknown) =>
    columnCount(gdd.list(items as never) as unknown as PropertySchema);

  it('has objects with nothing in them that needs more room', () => {
    const name = gdd.singleLine();
    const two = gdd.object({ a: name, b: gdd.boolean() });
    expect(count(player)).toBe(4);
    expect(
      count(
        gdd.object({
          name,
          side: gdd.select(['a', 'b']),
          color: gdd.colorRRGGBB(),
          photo: gdd.imagePath(),
          two,
        })
      )
    ).toBe(6);
    expect(count(name)).toBe(0);
    for (const no of [
      gdd.list(name),
      gdd.multiLine(),
      gdd.object({}),
      gdd.selectMultiple(['a', 'b']),
      gdd.object({ a: name, b: name, c: name }),
      gdd.object({ two }),
      Type.Union([Type.String(), Type.Number()]),
    ]) {
      expect(count(gdd.object({ name, no: no as never }))).toBe(0);
    }
  });

  const fits = (items: unknown, path: (string | number)[], width: number) =>
    fitsTable(
      gdd.list(items as never) as unknown as PropertySchema,
      path,
      width
    );

  it('is one with 80 px a column, and room for the controls of a row', () => {
    expect(fits(player, ['players'], 415)).toBe(false);
    expect(fits(player, ['players'], 416)).toBe(true);
    expect(fits(player, ['teams', 0, 'players'], 416)).toBe(false);
    expect(fits(gdd.singleLine(), ['names'], 5000)).toBe(false);
  });

  it('needs 110 px for a colour, also in an object in the row', () => {
    const color = gdd.colorRRGGBB();
    const name = gdd.singleLine();
    const kit = gdd.object({ name, color, away: gdd.object({ color, name }) });
    // 84 for the controls, 12 around the list, and 2 × 80 + 2 × 110.
    expect(fits(kit, ['kits'], 475)).toBe(false);
    expect(fits(kit, ['kits'], 476)).toBe(true);

    form(gdd.object({ kits: gdd.list(kit) }), { kits: [] }, undefined, wide);
    const table = row('kits').querySelector('table')!;
    expect(table.style.minWidth).toBe('464px');
    const widths = [...table.tHead!.querySelectorAll('th')].map(
      (th) => (parseFloat(th.style.width || '0') / 100) * 464
    );
    expect(widths.map(Math.round)).toEqual([0, 0, 110, 110, 0, 0]);
  });

  it('needs 126 px for a colour with alpha', () => {
    const kit = gdd.object({
      color: gdd.colorRRGGBB(),
      shade: gdd.colorRRGGBBAA(),
    });
    // 84 for the controls, 12 around the list, 110 and 126.
    expect(fits(kit, ['kits'], 331)).toBe(false);
    expect(fits(kit, ['kits'], 332)).toBe(true);

    form(gdd.object({ kits: gdd.list(kit) }), { kits: [] }, undefined, wide);
    const table = row('kits').querySelector('table')!;
    expect(table.style.minWidth).toBe('320px');
    const widths = [...table.tHead!.querySelectorAll('th')].map(
      (th) => (parseFloat(th.style.width || '0') / 100) * 320
    );
    expect(widths.map(Math.round)).toEqual([0, 110, 126, 0]);
  });
});

describe('a table', () => {
  it('has a caption, a header for each column and one for each row', () => {
    form(team, squad, undefined, wide);
    const table = row('players').querySelector('table')!;
    expect(table.caption!.textContent).toBe('Players');
    const columns = [...table.tHead!.querySelectorAll('th')];
    expect(columns.every((th) => th.scope === 'col')).toBe(true);
    expect(columns.map(text)).toEqual([
      'Row',
      'Name',
      'rank',
      'Club · Name',
      'Club · city',
      'Actions',
    ]);
    expect(columns[2]!.title).toBe('In the league');
    const rows = [...table.querySelectorAll('tbody th')] as HTMLElement[];
    expect(rows.every((th) => th.getAttribute('scope') === 'row')).toBe(true);
    expect(rows.map(text)).toEqual(['Row 1', 'Row 2', 'Row 3']);
    // As many cells as columns, in every part of a row.
    for (const line of table.querySelectorAll('tr')) {
      const cells = [...line.children] as HTMLTableCellElement[];
      expect(cells.reduce((sum, cell) => sum + cell.colSpan, 0)).toBe(6);
    }
  });

  /** The names of what is in a row, but for the row's own buttons. */
  const labels = (path: string) =>
    [...row(path).querySelectorAll('.cells :is(input, select, button)')]
      .filter((el) => !(el as HTMLElement).hidden)
      .map(
        (el) =>
          el.getAttribute('aria-label') ??
          text((el as HTMLInputElement).labels![0]!)
      );

  it('names each control by its column and its row, also after a move', () => {
    const schema = gdd.object({
      players: gdd.list(
        gdd.object({
          name: gdd.singleLine({ label: 'Name' }),
          club: gdd.object(
            { photo: Type.Optional(gdd.imagePath({ examples: ['a.png'] })) },
            { label: 'Club' }
          ),
        })
      ),
    });
    const value = {
      players: [
        { name: 'A', club: {} },
        { name: 'B', club: { photo: '' } },
      ],
    };
    form(schema, value, undefined, wide);
    const of = (n: number) => [
      `Name, row ${n}`,
      `Club · photo, row ${n}`,
      `Placeholder picture for Club · photo, row ${n}`,
      `Example for Club · photo, row ${n}`,
    ];
    const last = (n: number) => [
      `Unset Club · photo, row ${n}`,
      `Actions for row ${n}`,
    ];
    const more = 'More for Club · photo, row';
    expect(labels('players/0')).toEqual([...of(1), `${more} 1`, ...last(1)]);
    expect(labels('players/1')).toEqual([...of(2), ...last(2)]);
    click('players/0', 'down');
    expect(labels('players/0')).toEqual([...of(1), ...last(1)]);
    expect(labels('players/1')).toEqual([...of(2), `${more} 2`, ...last(2)]);
  });

  it('refers to nothing that is not on the page', () => {
    form(team, { ...squad, players: [kim, null, sam] }, undefined, wide);
    click('players/2', 'json');
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const name of [
      'for',
      'aria-describedby',
      'aria-labelledby',
      'aria-controls',
    ]) {
      for (const el of document.querySelectorAll(`[${name}]`)) {
        for (const id of el.getAttribute(name)!.split(' ')) {
          expect(ids).toContain(id);
        }
      }
    }
  });

  it('counts the characters of a cell only when it has too many', () => {
    form(team, squad, undefined, wide);
    const counter = row('players/0/name').querySelector('.counter')!;
    // The style sheet hides it without the class.
    expect(counter.matches('.over')).toBe(false);
    type(input('players/0/name'), 'Kimberley');
    expect(counter.matches('.over')).toBe(true);
    expect(text(counter)).toBe('9 / 8');
  });

  it('says which keys it has no column for', () => {
    const more = { ...kim, age: 3, club: { ...kim.club, founded: 1 } };
    const built = form(team, { ...squad, players: [more] }, undefined, wide);
    expect(text(row('players/0').querySelector('.notes')!)).toBe(
      '1 more key: age 1 more key in Club: founded'
    );
    type(input('players/0/club/name'), 'X');
    expect(sent(built).players).toMatchObject([
      { age: 3, club: { name: 'X', founded: 1 } },
    ]);
  });
});

describe('an object that is not in a row of a table', () => {
  it('is said at the row, and made by what is typed in its cells', () => {
    const built = form(
      team,
      { title: 'A', players: [{ name: 'Sam', rank: 3 }] },
      undefined,
      wide
    );
    button('1 problem').click();
    expect(focus()).toBe(row('players/0'));
    expect(text(row('players/0').querySelector('.notes')!)).toBe(
      'club is required'
    );
    type(input('players/0/club/name'), 'E');
    expect(sent(built).players).toEqual([
      { name: 'Sam', rank: 3, club: { name: 'E' } },
    ]);
    button('1 problem').click();
    expect(focus()).toBe(input('players/0/club/city'));
  });
});

describe('the menu of a table row', () => {
  const schema = gdd.object({
    people: gdd.list(
      gdd.object({
        name: gdd.singleLine(),
        nick: Type.Optional(gdd.singleLine()),
      })
    ),
  });
  const people = [{ name: 'A', nick: 'a' }, { name: 'B' }];
  const menu = (i: number) => part(`people/${i}`, 'menu');
  const isOpen = (i: number) => {
    const open = menu(i).getAttribute('aria-expanded') === 'true';
    // What its cells have beside their controls is shown with it.
    expect(isShown(part(`people/${i}`, 'remove'))).toBe(open);
    expect(isShown(part(`people/${i}/nick`, 'unset'))).toBe(open);
    return open;
  };

  it('has the row’s actions and those of its cells, and is closed', () => {
    const built = form(schema, { people }, undefined, wide);
    expect([isOpen(0), isOpen(1)]).toEqual([false, false]);
    menu(0).click();
    expect([isOpen(0), isOpen(1)]).toEqual([true, false]);
    button('Unset nick, row 1').click();
    expect(sent(built).people).toEqual([{ name: 'A' }, { name: 'B' }]);
    expect(isOpen(0)).toBe(true);
    menu(0).click();
    expect(isOpen(0)).toBe(false);
  });

  it('closes with Escape, and gives the focus back', () => {
    form(schema, { people }, undefined, wide);
    menu(0).click();
    part('people/0', 'remove').focus();
    expect(press(focus(), 'Escape')).toBe(true);
    expect(isOpen(0)).toBe(false);
    expect(focus()).toBe(menu(0));
    // Not from a cell, and nothing to close: the key is left alone.
    expect(press(focus(), 'Escape')).toBe(false);
    menu(0).click();
    expect(press(input('people/0/name'), 'Escape')).toBe(false);
    expect(isOpen(0)).toBe(true);
  });

  it('stays open over a move, and an undo opens it for the focus', () => {
    form(schema, { people }, undefined, wide);
    menu(0).click();
    const down = part('people/0', 'down');
    down.focus();
    down.click();
    expect([isOpen(0), isOpen(1)]).toEqual([false, true]);
    expect(focus()).toBe(part('people/1', 'up'));
    button('Undo').focus();
    button('Undo').click();
    expect([isOpen(0), isOpen(1)]).toEqual([true, false]);
    expect(focus()).toBe(part('people/0', 'down'));
  });
});

describe('⊘ of an object in a row of a table', () => {
  const address = (name: string) =>
    gdd.object(
      { town: gdd.singleLine(), zip: Type.Optional(gdd.integer()) },
      { label: name }
    );
  const schema = gdd.object({
    people: gdd.list(
      gdd.object({
        name: gdd.singleLine(),
        home: Type.Optional(address('Home')),
        work: Type.Optional(address('Work')),
        birth: address('Birth'),
      })
    ),
  });
  const at = (town: string) => ({ town, zip: 1 });
  const ada = { name: 'Ada', home: at('A'), work: at('B'), birth: at('C') };
  const ben = { name: 'Ben', birth: at('D') };
  const people = [ada, ben];
  const unset = (i: number, key = 'home') =>
    part(`people/${i}`, `unset-${key}`);
  const open = (onChange?: (kind: string) => void, value: unknown[] = people) =>
    form(schema, { people: value }, onChange, wide);
  /** Clicks it as a user does, who has the menu open. */
  const press = (el: HTMLButtonElement) => {
    const menu = el
      .closest('.table-row')!
      .querySelector<HTMLButtonElement>('[data-part="menu"]')!;
    if (menu.getAttribute('aria-expanded') === 'false') menu.click();
    expect(isShown(el)).toBe(true);
    el.focus();
    el.click();
  };

  it('is in the row’s menu, by name, for one that is optional', () => {
    open();
    const buttons = (i: number) =>
      [
        ...row(`people/${i}`).querySelectorAll<HTMLButtonElement>(
          '.menu [data-part^="unset"]'
        ),
      ].map((el) => [text(el), el.getAttribute('aria-label'), el.disabled]);
    expect(buttons(0)).toEqual([
      ['⊘ Home', 'Unset Home, row 1', false],
      ['⊘ Work', 'Unset Work, row 1', false],
    ]);
    // Nothing to take away.
    expect(buttons(1)).toEqual([
      ['⊘ Home', 'Unset Home, row 2', true],
      ['⊘ Work', 'Unset Work, row 2', true],
    ]);
  });

  it('takes the object away in one change, and Undo brings it back', () => {
    const onChange = vi.fn();
    const built = open(onChange);
    type(input('people/0/home/zip'), '1e');
    onChange.mockClear();
    press(unset(0));
    const { home: _, ...rest } = ada;
    expect(sent(built)).toEqual({ people: [rest, ben] });
    expect(input('people/0/home/town').value).toBe('');
    expect(input('people/0/work/town').value).toBe('B');
    expect(onChange.mock.calls).toEqual([['structure']]);
    expect(status()).toBe('Home, row 1 unset. Undo');
    // Where it would be set again, and the menu is done with.
    expect(focus()).toBe(input('people/0/home/town'));
    expect(isShown(unset(0))).toBe(false);
    expect(unset(0).disabled).toBe(true);
    type(input('people/0/home/town'), 'X');
    expect(unset(0).disabled).toBe(false);
    press(unset(0));

    button('Undo').click();
    expect(sent(built)).toMatchObject({
      people: [{ home: { town: 'X' } }, {}],
    });
    expect(focus()).toBe(unset(0));
    expect(isShown(focus())).toBe(true);
  });

  it('brings back what was half typed in it with the Undo', () => {
    const built = open();
    type(input('people/0/home/zip'), '1e');
    press(unset(0));
    expect(withheld(built)).toEqual([]);
    button('Undo').click();
    expect(input('people/0/home/zip').value).toBe('1e');
    expect(withheld(built)).toHaveLength(1);
    type(input('people/0/home/zip'), '1');
    expect(sent(built)).toEqual({ people });
  });

  it('acts on its row where that is now', () => {
    const built = open(undefined, [ada, ada, ada]);
    const button = unset(0);
    type(input('people/0/name'), 'Moved');
    click('people/0', 'down');
    expect(unset(1)).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('Unset Home, row 2');
    press(button);
    const { home: _, ...rest } = ada;
    expect(sent(built).people).toEqual([ada, { ...rest, name: 'Moved' }, ada]);
    expect(focus()).toBe(input('people/1/home/town'));
    expect(status()).toBe('Home, row 2 unset. Undo');

    // And after a row above is gone.
    const last = unset(2);
    click('people/0', 'remove');
    press(last);
    expect(sent(built).people).toEqual([{ ...rest, name: 'Moved' }, rest]);
  });

  it('is only in the cell of one that is shown as JSON', () => {
    const built = open(undefined, [{ ...ada, home: 3 }, ben]);
    expect(unset(0)).toBeUndefined();
    expect(unset(0, 'work')).toBeDefined();
    button('Unset Home, row 1').click();
    const { home: _, ...rest } = ada;
    expect(sent(built).people).toEqual([rest, ben]);
    expect(unset(0).disabled).toBe(true);
  });
});

describe('JSON in a table', () => {
  it('is over the columns of an object that does not fit', () => {
    const built = form(
      team,
      { title: 'A', players: [{ ...kim, club: 3 }, alex] },
      undefined,
      wide
    );
    const cell = row('players/0/club') as HTMLTableCellElement;
    expect(text(cell)).toContain('Not an object: edited as JSON');
    expect(cell.colSpan).toBe(2);
    type(control('players/0/club'), JSON.stringify(kim.club));
    expect(sent(built).players).toEqual([kim, alex]);
  });

  it('that was opened in a card is there too, with its edits', () => {
    let built = form(team, squad);
    button('JSON of Club').click();
    type(control('players/0/club', '[data-part="view"]'), '{"name":"Z"}');
    built = reload(team, built, wide);
    const cell = row('players/0/club') as HTMLTableCellElement;
    expect(cell.colSpan).toBe(2);
    expect(withheld(built)).toHaveLength(1);
    button('Apply the JSON of Club, row 1').click();
    expect(input('players/0/club/name').value).toBe('Z');
    expect(sent(built).players).toMatchObject([
      { club: { name: 'Z' } },
      {},
      {},
    ]);
    // The rest of the row is as it was.
    expect(row('players/0').querySelectorAll('.cells > *')).toHaveLength(6);
  });

  it('of a row opens from its menu, over all columns, and closes', () => {
    const built = form(team, squad, undefined, wide);
    part('players/1', 'menu').click();
    part('players/1', 'json').focus();
    click('players/1', 'json');
    expect(focus()).toBe(control('players/1', '[data-part="view"]'));
    type(focus() as HTMLTextAreaElement, JSON.stringify(kim));
    click('players/1', 'up');
    expect(withheld(built)).toHaveLength(1);
    button('Apply the JSON of row 1').click();
    expect(sent(built).players).toEqual([kim, kim, sam]);
    expect(input('players/0/name').value).toBe('Kim');
    expect(isTable('players')).toBe(true);
  });
});

describe('the width of the form', () => {
  let resize = () => {};
  const disconnect = vi.fn();
  const stub = () =>
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect = disconnect;
      }
    );
  afterEach(() => {
    vi.unstubAllGlobals();
    disconnect.mockClear();
  });
  /** A form whose width can change. */
  const resizable = (
    value: Record<string, unknown> = squad,
    layouts?: Layouts
  ) => {
    stub();
    let width = 380;
    const onChange = vi.fn();
    const built = form(team, value, onChange, {
      width: () => width,
      layouts,
    });
    return {
      built,
      onChange,
      to(next: number) {
        width = next;
        resize();
      },
    };
  };

  it('makes a list a table or cards, with the draft as it is', () => {
    const { built, onChange, to } = resizable();
    type(input('players/1/rank'), '1e');
    onChange.mockClear();
    const record = built.record();
    expect(isTable('players')).toBe(false);
    to(416);
    expect(isTable('players')).toBe(true);
    expect(input('players/1/rank').value).toBe('1e');
    expect(input('players/1/rank').getAttribute('aria-invalid')).toBe('true');
    to(415);
    expect(isTable('players')).toBe(false);
    expect(input('players/1/rank').value).toBe('1e');
    expect(built.record()).toEqual(record);
    expect(withheld(built)).toHaveLength(1);
    // Neither an edit nor something to store.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps the focus, also in a card that is closed', () => {
    const { to } = resizable({ ...squad, players: [kim, alex, sam, kim] });
    to(1000);
    input('players/2/club/city').focus();
    to(300);
    expect(focus()).toBe(input('players/2/club/city'));
    expect(isShown(focus())).toBe(true);
    to(1000);
    expect(focus()).toBe(input('players/2/club/city'));
  });

  it('leaves a list alone that stays what it is', () => {
    const { to } = resizable();
    to(1000);
    const cell = input('players/0/name');
    to(1200);
    expect(input('players/0/name')).toBe(cell);
    // Not on the page: its width says nothing.
    to(0);
    expect(input('players/0/name')).toBe(cell);
  });

  it('is not followed any more once another form has its place', () => {
    const { built, to } = resizable();
    const late = built.element;
    late.remove();
    // Built, and not on the page yet.
    resize();
    expect(disconnect).not.toHaveBeenCalled();
    document.body.append(late);
    to(1000);
    expect(isTable('players')).toBe(true);
    expect(disconnect).not.toHaveBeenCalled();
    document.body.replaceChildren();
    to(300);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(late.querySelector('table')).not.toBeNull();
  });

  it.each([
    { layout: 'cards', at: 380, then: 1000 },
    { layout: 'table', at: 1000, then: 380 },
  ] as const)(
    'does not change a list that $layout was pressed on, also when it was that',
    ({ layout, at, then }) => {
      const other = layout === 'table' ? 'cards' : 'table';
      for (const presses of [[layout], [other, layout]]) {
        const kept = new Map<string, Layout>();
        const { built, to } = resizable(squad, kept);
        to(at);
        for (const press of presses) click('players', press);
        to(then);
        expect(isTable('players')).toBe(layout === 'table');
        expect([...kept.values()]).toEqual([layout]);
        reload(team, built, { width: () => then, layouts: kept });
        expect(isTable('players')).toBe(layout === 'table');
      }
    }
  );

  it('keeps the offer to undo', () => {
    const { built, to } = resizable();
    click('players/0', 'remove');
    to(1000);
    button('Undo').click();
    expect(sent(built)).toEqual(squad);
    expect(isTable('players')).toBe(true);
  });
});

describe('Table | Cards', () => {
  const show = (path: string, layout: Layout) => click(path, layout);
  const pressed = (path: string) =>
    ['table', 'cards'].filter(
      (layout) => part(path, layout).getAttribute('aria-pressed') === 'true'
    );

  it('is on lists that can be a table only, named by the list', () => {
    form(gdd.object({ a: gdd.list(player), b: gdd.list(gdd.integer()) }), {
      a: [kim],
      b: [1],
    });
    expect(part('a', 'table').getAttribute('aria-label')).toBe(
      'Show a as a table'
    );
    expect(part('a', 'cards').getAttribute('aria-label')).toBe(
      'Show a as cards'
    );
    expect(part('b', 'table')).toBeUndefined();
  });

  it('shows a list in the other way, with what is half typed, and undo', () => {
    const built = form(team, squad);
    expect(pressed('players')).toEqual(['cards']);
    type(input('players/0/rank'), '1e');
    part('players', 'table').focus();
    show('players', 'table');
    expect(isTable('players')).toBe(true);
    expect(pressed('players')).toEqual(['table']);
    expect(focus()).toBe(part('players', 'table'));
    expect(input('players/0/rank').value).toBe('1e');
    click('players/1', 'remove');
    show('players', 'cards');
    button('Undo').click();
    expect(isTable('players')).toBe(false);
    expect(withheld(built)).toHaveLength(1);
  });

  it('is remembered', () => {
    const kept = new Map<string, Layout>();
    const options = { width: () => 0, layouts: kept };
    const built = form(team, squad, undefined, options);
    show('players', 'table');
    expect([...kept.values()]).toEqual(['table']);
    reload(team, built, options);
    expect(isTable('players')).toBe(true);
    show('players', 'cards');
    expect([...kept.values()]).toEqual(['cards']);
    expect(isTable('players')).toBe(false);
  });

  it('is one choice for the lists in the same place of each row', () => {
    const league = gdd.object({ teams: gdd.list(team) });
    const built: DataForm = form(league, { teams: [squad, squad] });
    show('teams/1/players', 'table');
    expect(isTable('teams/0/players')).toBe(true);
    expect(isTable('teams/1/players')).toBe(true);
    click('teams/0', 'remove');
    type(input('teams/0/players/2/name'), 'Samuel');
    expect(sent(built).teams).toMatchObject([
      { players: [kim, alex, { name: 'Samuel' }] },
    ]);
  });
});
