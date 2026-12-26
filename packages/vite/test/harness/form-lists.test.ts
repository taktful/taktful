// @vitest-environment happy-dom
import { gdd, Type } from '@taktful/schema';
import { describe, expect, it, vi } from 'vitest';
import type { ChangeKind } from '../../src/harness/form.ts';
import {
  alt,
  button,
  click,
  control,
  focus,
  form,
  layouts,
  names,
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

const player = gdd.object(
  {
    name: gdd.singleLine({ label: 'Name', default: 'New' }),
    rank: gdd.integer({ default: 0 }),
    club: gdd.object({ name: gdd.singleLine(), city: gdd.singleLine() }),
    goals: gdd.list(gdd.integer({ default: 1 }), { default: [] }),
  },
  { label: 'Player', description: 'Someone in the squad' }
);
const team = gdd.object({
  title: gdd.singleLine({ default: '' }),
  players: gdd.list(player, { label: 'Players' }),
  sizes: gdd.list(gdd.integer({ default: 5 })),
});
const club = (name: string) => ({ name, city: `${name} City` });
const kim = { name: 'Kim', rank: 1, club: club('N'), goals: [12, 80] };
const alex = { name: 'Alex', rank: 2, club: club('S'), goals: [] };
const sam = { name: 'Sam', rank: 3, club: club('E'), goals: [7] };
const squad = { title: 'A', players: [kim, alex, sam], sizes: [1, 2, 3] };

const summary = (path: string) =>
  text(row(path).querySelector(':scope > .head summary')!);
/** Whether a card shows its fields. */
const isOpen = (path: string) => {
  const details = row(path).querySelector<HTMLDetailsElement>(
    ':scope > .head > details'
  )!;
  const fields = row(path).querySelector<HTMLElement>(':scope > .fields')!;
  expect(fields.hidden).toBe(!details.open);
  return details.open;
};
const toggle = (path: string) => {
  const details = row(path).querySelector<HTMLDetailsElement>(
    ':scope > .head > details'
  )!;
  details.open = !details.open;
  details.dispatchEvent(new Event('toggle'));
};

describe('the rows of a list', () => {
  it('gives an object a card, by its first texts, and anything else one line', () => {
    form(team, {
      ...squad,
      players: [kim, { goals: [1] }, { ...alex, name: '' }],
    });
    // The second lacks a name, a rank and a club.
    expect(tags('players')).toBe('required 3 rows 3 problems');
    expect(row('players/0').matches('.card')).toBe(true);
    expect(summary('players/0')).toBe('Row 1 Kim · 1');
    expect(summary('players/1')).toBe('Row 2');
    expect(summary('players/2')).toBe('Row 3 2');
    type(control('players/2/name'), 'Alex');
    expect(summary('players/2')).toBe('Row 3 Alex · 2');
    expect(control<HTMLInputElement>('sizes/1').value).toBe('2');
    expect(text(row('sizes/1').querySelector('label')!)).toBe('Row 2');
    // The rows have no ⊘, and their description is the list's, once.
    expect(row('sizes/1').querySelector('[data-part="unset"]')).toBeNull();
    expect(
      document.body.textContent!.split('Someone in the squad')
    ).toHaveLength(2);
  });

  it('has the buttons of a card outside its summary', () => {
    form(team, squad);
    expect(document.querySelectorAll('summary button')).toHaveLength(0);
  });

  it('sends what is typed in a cell', () => {
    const onChange = vi.fn();
    const built = form(team, squad, onChange);
    type(control('players/1/club/name'), 'West');
    type(control('players/0/goals/1'), '81');
    type(control('sizes/2'), '4');
    expect(sent(built)).toEqual({
      title: 'A',
      players: [
        { ...kim, goals: [12, 81] },
        { ...alex, club: { ...alex.club, name: 'West' } },
        sam,
      ],
      sizes: [1, 2, 4],
    });
    expect(onChange.mock.calls).toEqual([['typing'], ['typing'], ['typing']]);
  });

  it('leaves no hole for a row that is emptied: its text is held back', () => {
    const schema = gdd.object({
      sizes: gdd.list(gdd.integer()),
      any: gdd.list(gdd.object({})),
    });
    const value = { sizes: [1, 2], any: [{ a: 1 }] };
    let built = form(schema, value);
    type(control('sizes/0'), '');
    type(control('any/0'), '');
    const isHeld = () => {
      expect(sent(built)).toEqual({});
      expect(withheld(built)).toEqual([
        { name: 'sizes', why: 'Row 1: not a number' },
        { name: 'any', why: 'Row 1: not valid JSON' },
      ]);
      expect(control('sizes/0').getAttribute('aria-invalid')).toBe('true');
      expect(control<HTMLInputElement>('sizes/0').value).toBe('');
      expect(built.record().value).toEqual(value);
    };
    isHeld();
    built = reload(schema, built);
    isHeld();
    type(control('sizes/0'), '3');
    type(control('any/0'), '{}');
    expect(sent(built)).toEqual({ sizes: [3, 2], any: [{}] });
  });

  it('shows a text, a choice and true or false as they are, each in a row', () => {
    const schema = gdd.object({
      texts: gdd.list(gdd.singleLine()),
      sides: gdd.list(gdd.select(['a', 'b'])),
      flags: gdd.list(gdd.boolean()),
    });
    const built = form(schema, {
      texts: ['x'],
      sides: ['a'],
      flags: [true],
    });
    type(control('texts/0'), '');
    pick(control('sides/0'), '1');
    control('flags/0').click();
    expect(sent(built)).toEqual({ texts: [''], sides: ['b'], flags: [false] });
    expect(
      control<HTMLSelectElement>('sides/0').querySelector('[value="unset"]')
    ).toBeNull();
  });

  it('shows a row that does not fit as JSON, with the buttons of a row', () => {
    const built = form(team, { players: [null, kim], sizes: ['x'] });
    expect(text(row('players/0'))).toContain('Not an object: edited as JSON');
    expect(text(row('sizes/0'))).toContain('Not a number: edited as JSON');
    click('players/0', 'down');
    click('sizes/0', 'remove');
    expect(sent(built)).toEqual({ players: [kim, null], sizes: [] });
  });
});

describe('cards', () => {
  const many = { players: [kim, alex, sam, kim] };

  it('are open in a list of three rows or fewer, closed in a longer one', () => {
    form(team, { players: [kim, alex, sam] });
    expect([0, 1, 2].map((i) => isOpen(`players/${i}`))).toEqual([
      true,
      true,
      true,
    ]);
    form(team, many);
    expect([0, 1, 2, 3].map((i) => isOpen(`players/${i}`))).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('stay as the user left them, over a move and a reload', () => {
    const onChange = vi.fn();
    let built = form(team, squad, onChange);
    toggle('players/0');
    expect(onChange.mock.calls).toEqual([['view']]);
    click('players/0', 'down');
    const open = () => [0, 1, 2].map((i) => isOpen(`players/${i}`));
    expect(open()).toEqual([true, false, true]);
    built = reload(team, built);
    expect(open()).toEqual([true, false, true]);
    toggle('players/1');
    built = reload(team, built);
    expect(open()).toEqual([true, true, true]);
    expect(built.record()).toMatchObject({ open: [], closed: [] });
  });

  it('that are open stay open when the list grows past three rows', () => {
    let built = form(team, squad);
    toggle('players/1');
    button('Add a row to Players').click();
    const open = () => [0, 1, 2, 3].map((i) => isOpen(`players/${i}`));
    expect(open()).toEqual([true, false, true, true]);
    built = reload(team, built);
    expect(open()).toEqual([true, false, true, true]);
  });

  /** What a card says of its problems while it is closed. */
  const count = (path: string) =>
    text(row(path).querySelector(':scope > .head > .tag.wrong')!);

  it('that are closed stay closed when the list gets down to three rows', () => {
    let built = form(team, many);
    toggle('players/3');
    click('players/0', 'remove');
    const open = () => [0, 1, 2].map((i) => isOpen(`players/${i}`));
    expect(open()).toEqual([false, false, true]);
    built = reload(team, built);
    expect(open()).toEqual([false, false, true]);
  });

  it('open when the graphic will find something wrong in them, and count it while closed', () => {
    const bad = { ...alex, rank: 'x', club: { name: 'S' } };
    const players = [kim, bad, sam, kim];
    let built = form(team, { players });
    const open = () => [0, 1, 2, 3].map((i) => isOpen(`players/${i}`));
    expect(open()).toEqual([false, true, false, false]);
    expect(count('players/1')).toBe('');
    expect(tags('players')).toBe('required 4 rows 2 problems');
    toggle('players/1');
    expect(count('players/1')).toBe('2 problems');
    built = reload(team, built);
    expect(open()).toEqual([false, false, false, false]);
    expect(count('players/1')).toBe('2 problems');
    // One that gets a problem from an edit elsewhere.
    click('players', 'json');
    type(
      control('players', '[data-part="view"]'),
      JSON.stringify([kim, bad, sam, { ...kim, rank: 'x' }])
    );
    button('Apply the JSON of Players').click();
    expect(open()).toEqual([false, false, false, true]);
  });

  it('open on the way to the first problem, also one closed by hand', () => {
    const squads = gdd.object({ teams: gdd.list(team) });
    const bad = { ...kim, club: { name: 'N' } };
    form(squads, { teams: [{ ...squad, players: [alex, bad] }] });
    toggle('teams/0');
    toggle('teams/0/players/1');
    button('1 problem').click();
    expect(isOpen('teams/0')).toBe(true);
    expect(isOpen('teams/0/players/1')).toBe(true);
    expect(focus()).toBe(control('teams/0/players/1/club/city'));
  });

  it('open when something in them is unfinished, and say so while closed', () => {
    let built = form(team, many);
    // Typed in a row that is closed after it.
    toggle('players/2');
    type(control('players/2/rank'), '1e');
    toggle('players/2');
    expect(isOpen('players/2')).toBe(false);
    expect(count('players/2')).toBe('1 problem');
    expect(tags('players')).toBe('required 4 rows 1 problem');
    // Closed by hand it stays closed; else it opens.
    built = reload(team, built);
    expect(isOpen('players/2')).toBe(false);
    toggle('players/2');
    built = reload(team, built);
    expect(isOpen('players/2')).toBe(true);
    type(control('players/2/rank'), '1');
    expect(tags('players')).toBe('required 4 rows');
    expect(sent(built).players).toHaveLength(4);
  });
});

describe('row actions', () => {
  it('names each button by its row, also after a move', () => {
    form(team, squad);
    const labels = () =>
      ['up', 'down', 'duplicate', 'remove'].map((name) =>
        part('sizes/1', name).getAttribute('aria-label')
      );
    const second = [
      'Move row 2 up',
      'Move row 2 down',
      'Duplicate row 2',
      'Remove row 2',
    ];
    expect(labels()).toEqual(second);
    click('sizes/1', 'up');
    expect(labels()).toEqual(second);
    expect(part('sizes/0', 'up').disabled).toBe(true);
    expect(part('sizes/0', 'up').title).toBe('Move row 1 up: it is the first');
    expect(part('sizes/2', 'down').disabled).toBe(true);
  });

  it('names what is in a row by the row too, also after a move', () => {
    const list = gdd.list(gdd.object({ photo: gdd.imagePath() }));
    const examples = [{ photo: 'x.png' }];
    form(
      gdd.object({
        cards: { ...list, items: { ...list.items, examples } },
        photos: gdd.list(gdd.imagePath()),
        any: gdd.list(gdd.object({})),
      }),
      {
        cards: [{ photo: '' }, { photo: '' }],
        photos: ['', ''],
        any: [{}, {}],
      }
    );
    const labels = (path: string, ...names: string[]) =>
      names.map((name) => part(path, name).getAttribute('aria-label'));
    const of = (n: number) => {
      expect(
        labels(`cards/${n - 1}`, 'json', 'example', 'placeholder')
      ).toEqual([
        `JSON of row ${n}`,
        `Example for row ${n}`,
        `Placeholder picture for row ${n}`,
      ]);
      expect(labels(`photos/${n - 1}`, 'placeholder')).toEqual([
        `Placeholder picture for row ${n}`,
      ]);
    };
    of(1);
    of(2);
    click('cards/0', 'json');
    const view = ['view', 'apply', 'cancel', 'copy'];
    expect(labels('cards/0', ...view)).toEqual([
      'JSON of row 1',
      'Apply the JSON of row 1',
      'Cancel the JSON of row 1',
      'Copy the JSON of row 1',
    ]);
    click('cards/1', 'up');
    expect(labels('cards/1', ...view)).toEqual([
      'JSON of row 2',
      'Apply the JSON of row 2',
      'Cancel the JSON of row 2',
      'Copy the JSON of row 2',
    ]);
    button('Cancel the JSON of row 2').click();
    click('photos/0', 'down');
    of(1);
    of(2);
  });

  it('moves the element of a row, with what is open and half typed in it', () => {
    const built = form(team, squad);
    type(control('players/0/rank'), '1e');
    type(control('players/0/goals/1'), '-');
    button('JSON of club').click();
    type(control('players/0/club', '[data-part="view"]'), '{');
    const element = row('players/0');
    const cell = control<HTMLInputElement>('players/0/goals/1');
    click('players/0', 'down');
    expect(row('players/1')).toBe(element);
    expect(control('players/1/goals/1')).toBe(cell);
    expect(withheld(built)).toEqual([
      {
        name: 'Players',
        why: 'Row 2 · rank: not a number, Row 2 · goals · Row 2: not a number, Row 2 · club: not valid JSON',
      },
    ]);
    expect(names(built.record().value.players)).toBe('Alex Kim Sam');
    // The other row has none of it.
    expect(control('players/0/rank').getAttribute('aria-invalid')).toBeNull();
  });

  it.each([1, 2])(
    'move, edit again, reload, repair: goes to the row that moved %s',
    (by) => {
      let built = form(team, squad);
      type(control('players/0/rank'), '1e');
      type(control('players/0/goals/0'), 'x');
      for (let i = 0; i < by; i++) click(`players/${i}`, 'down');
      type(control(`players/${by}/rank`), '1e+');
      type(control(`players/${by}/name`), 'Kimmy');
      type(control('players/0/name'), 'Alexa');
      built = reload(team, built);
      const rank = control<HTMLInputElement>(`players/${by}/rank`);
      expect(rank.value).toBe('1e+');
      type(rank, '1e2');
      type(control(`players/${by}/goals/0`), '13');
      expect(withheld(built)).toEqual([]);
      const moved = { ...kim, name: 'Kimmy', rank: 100, goals: [13, 80] };
      const first = { ...alex, name: 'Alexa' };
      expect(sent(built).players).toEqual(
        by === 1 ? [first, moved, sam] : [first, sam, moved]
      );
    }
  );

  it('acts on the row where it is now, after rows above it came and went', () => {
    const built = form(team, squad);
    const last = part('players/2', 'remove');
    const cell = control<HTMLInputElement>('players/2/goals/0');
    click('players/0', 'remove');
    click('players/0', 'duplicate');
    expect(names(sent(built).players)).toBe('Alex Alex Sam');
    type(cell, '8');
    expect(sent(built).players).toMatchObject([{}, {}, { goals: [8] }]);
    // In the list in the row too: it has another row above it now.
    part('players/2', 'add').click();
    expect(sent(built).players).toMatchObject([{}, {}, { goals: [8, 1] }]);
    last.click();
    expect(names(sent(built).players)).toBe('Alex Alex');
  });

  it('removes a row with what was half typed in it', () => {
    const built = form(team, squad);
    type(control('sizes/1'), '-');
    click('sizes/1', 'remove');
    expect(withheld(built)).toEqual([]);
    expect(sent(built).sizes).toEqual([1, 3]);
    expect(control<HTMLInputElement>('sizes/1').value).toBe('3');
  });

  it('duplicates a row right below it, with nothing shared', () => {
    const built = form(team, squad);
    click('players/0', 'duplicate');
    expect(names(sent(built).players)).toBe('Kim Kim Alex Sam');
    expect(isOpen('players/1')).toBe(true);
    type(control('players/1/goals/0'), '99');
    type(control('players/1/club/name'), 'X');
    expect(sent(built).players).toMatchObject([
      kim,
      { club: { name: 'X' }, goals: [99, 80] },
      alex,
      sam,
    ]);
  });

  it('duplicates what was edited in a row as edited, so no default is blamed for it', () => {
    const cause = 'must be >= 0 (the default is the cause)';
    const n = gdd.integer({ default: -1, minimum: 0 });
    const built = form(gdd.object({ rows: gdd.list(gdd.object({ n })) }), {
      rows: [{ n: -1 }, { n: -1 }],
    });
    const why = (i: number) =>
      text(row(`rows/${i}/n`).querySelector('.problem')!);
    expect([why(0), why(1)]).toEqual([cause, cause]);
    // To the same as the default gives, by hand.
    type(control('rows/0/n'), '-1');
    click('rows/0', 'duplicate');
    click('rows/2', 'duplicate');
    expect(sent(built).rows).toEqual(Array(4).fill({ n: -1 }));
    expect([0, 1, 2, 3].map(why)).toEqual([
      'must be >= 0',
      'must be >= 0',
      cause,
      cause,
    ]);
  });

  it('does not duplicate a row that is not all in the data, and says why', () => {
    const built = form(team, squad);
    const copy = part('players/0', 'duplicate');
    expect(copy.disabled).toBe(false);
    type(control('players/0/rank'), '1e');
    expect(copy.disabled).toBe(true);
    expect(copy.title).toBe(
      'Duplicate row 1: not all of it is a value (rank: not a number)'
    );
    // The list in the row is one thing, the rows beside it another.
    expect(part('players/1', 'duplicate').disabled).toBe(false);
    type(control('players/0/rank'), '1');
    expect(copy.disabled).toBe(false);

    button('JSON of club').click();
    expect(copy.disabled).toBe(false);
    type(control('players/0/club', '[data-part="view"]'), '{}');
    expect(copy.disabled).toBe(true);
    expect(copy.title).toContain('club: JSON with edits, not applied');
    button('Cancel the JSON of club').click();
    expect(copy.disabled).toBe(false);
    expect(sent(built)).toEqual(squad);
  });

  it('adds a row with its defaults at the end', () => {
    const onChange = vi.fn();
    const built = form(team, squad, onChange);
    button('Add a row to sizes').click();
    button('Add a row to Players').click();
    expect(sent(built)).toMatchObject({
      players: [kim, alex, sam, { name: 'New', rank: 0, goals: [] }],
      sizes: [1, 2, 3, 5],
    });
    expect(onChange.mock.calls).toEqual([['structure'], ['structure']]);
  });

  it('adds an empty value where the schema has no default', () => {
    const list = (items: object) => ({ type: 'array', items });
    const built = form({
      properties: {
        texts: list({ type: 'string' }),
        objects: list({
          properties: { a: { type: 'string' } },
          type: 'object',
        }),
        any: list({}),
      },
    });
    for (const key of ['texts', 'objects', 'any']) {
      button(`Add a row to ${key}`).click();
    }
    expect(sent(built)).toEqual({ texts: [''], objects: [{}], any: [null] });
  });
});

describe('the focus', () => {
  it('goes to the first field of a new row', () => {
    form(team, squad);
    button('Add a row to sizes').click();
    expect(focus()).toBe(control('sizes/3'));
    button('Add a row to Players').click();
    expect(focus()).toBe(control('players/3/name'));
    click('players/0', 'duplicate');
    expect(focus()).toBe(control('players/1/name'));
  });

  it('goes to the same button of the next row, the previous, then Add', () => {
    form(team, squad);
    click('sizes/1', 'remove');
    expect(focus()).toBe(part('sizes/1', 'remove'));
    click('sizes/1', 'remove');
    expect(focus()).toBe(part('sizes/0', 'remove'));
    click('sizes/0', 'remove');
    expect(focus()).toBe(button('Add a row to sizes'));
  });

  it('stays on the arrow used, or goes to the other at the end', () => {
    form(team, { sizes: [1, 2, 3] });
    const down = part('sizes/0', 'down');
    down.focus();
    down.click();
    expect(focus()).toBe(down);
    down.click();
    expect(down.disabled).toBe(true);
    expect(focus()).toBe(part('sizes/2', 'up'));
  });
});

describe('Alt and an arrow key', () => {
  it('moves the row the focus is in, which keeps it', () => {
    const built = form(team, squad);
    const cell = control<HTMLInputElement>('players/0/club/name');
    cell.focus();
    expect(alt(cell, 'ArrowDown')).toBe(true);
    expect(names(sent(built).players)).toBe('Alex Kim Sam');
    expect(focus()).toBe(cell);
    expect(alt(cell, 'ArrowUp')).toBe(true);
    // It is the first now: nothing moves.
    alt(cell, 'ArrowUp');
    expect(names(sent(built).players)).toBe('Kim Alex Sam');
    expect(focus()).toBe(cell);
  });

  it('moves the innermost row only', () => {
    const built = form(team, squad);
    const cell = control('players/0/goals/0');
    alt(cell, 'ArrowDown');
    // At the end of its list the row around it stays too.
    alt(cell, 'ArrowDown');
    expect(sent(built).players).toEqual([
      { ...kim, goals: [80, 12] },
      alex,
      sam,
    ]);
  });

  it('does nothing in a select, or with another key held', () => {
    const schema = gdd.object({
      sides: gdd.list(gdd.select(['a', 'b'])),
      sizes: gdd.list(gdd.integer()),
    });
    const value = { sides: ['a', 'b'], sizes: [1, 2] };
    const built = form(schema, value);
    expect(alt(control('sides/0'), 'ArrowDown')).toBe(false);
    for (const key of ['shiftKey', 'ctrlKey', 'metaKey']) {
      expect(alt(control('sizes/0'), 'ArrowDown', { [key]: true })).toBe(false);
    }
    expect(alt(control('sizes/0'), 'ArrowDown', { altKey: false })).toBe(false);
    expect(sent(built)).toEqual(value);
  });
});

describe('limits', () => {
  const limited = gdd.object({
    sizes: Type.Optional(
      gdd.list(gdd.integer({ default: 0 }), { minItems: 2, maxItems: 3 })
    ),
  });

  const countTag = () =>
    [...row('sizes').querySelectorAll('.tag')].find((el) =>
      /^\d+ rows?\b/.test(text(el))
    )!;

  it('are beside the count, and disable what would break them', () => {
    form(limited, { sizes: [1, 2] });
    expect(countTag().matches('.wrong')).toBe(false);
    expect(tags('sizes')).toBe('2 rows · 2–3');
    expect(part('sizes/0', 'remove').disabled).toBe(true);
    expect(part('sizes/0', 'remove').title).toBe(
      'Remove row 1: the list has at least 2'
    );
    button('Add a row to sizes').click();
    expect(tags('sizes')).toBe('3 rows · 2–3');
    expect(part('sizes/0', 'remove').disabled).toBe(false);
    expect(button('Add a row to sizes').disabled).toBe(true);
    expect(part('sizes/0', 'duplicate').disabled).toBe(true);
    expect(part('sizes/0', 'duplicate').title).toBe(
      'Duplicate row 1: the list has at most 3'
    );
  });

  it.each([
    [[1, 2, 3, 4, 5], '5 rows · 2–3', 'must have at most 3 items', 'remove'],
    [[1], '1 row · 2–3', 'must have at least 2 items', 'duplicate'],
  ])(
    'keep %j as it is, and leave the way back open',
    (sizes, tag, why, way) => {
      const built = form(limited, { sizes });
      expect(sent(built)).toEqual({ sizes });
      expect(tags('sizes')).toBe(tag);
      // Said in words once: at the end of the rows, where Add row is.
      const problem = row('sizes').querySelector(':scope > .problem')!;
      expect(text(problem)).toBe(why);
      expect(problem.nextElementSibling).toBe(part('sizes', 'add'));
      expect(countTag().matches('.wrong')).toBe(true);
      expect(row('sizes').getAttribute('aria-invalid')).toBe('true');
      const described = row('sizes')
        .getAttribute('aria-describedby')!
        .split(' ');
      expect(described).toContain(problem.id);
      expect(described).toContain(countTag().id);
      expect(part('sizes/0', way).disabled).toBe(false);
      expect(button('Add a row to sizes').disabled).toBe(way === 'remove');
      expect(part('sizes/0', 'remove').disabled).toBe(way !== 'remove');
    }
  );

  it('do not stop a list from being unset, or added to one row at a time', () => {
    const built = form(limited, { sizes: [1, 2] });
    button('Unset sizes').click();
    expect(sent(built)).toEqual({});
    button('Add a row to sizes').click();
    expect(sent(built)).toEqual({ sizes: [0] });
    expect(tags('sizes')).toBe('1 row · 2–3');
    expect(countTag().matches('.wrong')).toBe(true);
  });
});

describe.each(layouts)('menus of a list, $name', ({ width }) => {
  const row1 = { name: 'A', photo: '' };
  const schema = gdd.object({
    people: Type.Optional(
      gdd.list(gdd.object({ name: gdd.singleLine(), photo: gdd.imagePath() }), {
        examples: [
          [row1],
          [
            { name: 'B', photo: '' },
            { name: 'C', photo: '' },
          ],
          [
            { name: 'D', photo: '' },
            { name: 'E', photo: '' },
          ],
          [],
        ],
      })
    ),
    group: gdd.object({
      tags: Type.Optional(gdd.list(gdd.singleLine(), { examples: [['x']] })),
    }),
  });
  const options = (path: string, name: string) =>
    [...part<HTMLSelectElement>(path, name).options].map((o) => text(o));

  it('starts one that is not set with a row or an example, on one line', () => {
    const built = form(schema, { group: {} }, undefined, { width });
    const line = row('people').querySelector(':scope > .line')!;
    expect(
      [...line.children].map((el) => el.getAttribute('aria-label'))
    ).toEqual(['Add a row to people', 'Example for people']);
    pick(part<HTMLSelectElement>('group/tags', 'example') as never, '0');
    expect(sent(built)).toEqual({ group: { tags: ['x'] } });
  });

  it('names the examples by their rows, with the first where two have as many', () => {
    form(schema, {}, undefined, { width });
    expect(options('people', 'example')).toEqual([
      'Example…',
      'Example 1: 1 row',
      'Example 2: 2 rows · B',
      'Example 3: 2 rows · D',
      'Example 4: 0 rows',
    ]);
  });

  it('fills all pictures of the list, or the one of a row', () => {
    const built = form(schema, { people: [row1, row1], group: {} }, undefined, {
      width,
    });
    expect(options('people', 'placeholder')[0]).toBe('Fill all pictures…');
    pick(part('people/1/photo', 'placeholder') as never, '800x450');
    const photos = () =>
      (sent(built).people as { photo: string }[]).map((p) =>
        p.photo.split('/').at(-1)
      );
    expect(photos()).toEqual(['', '800x450.svg']);
    pick(part('people', 'placeholder') as never, '1080x1080');
    expect(photos()).toEqual(['1080x1080.svg', '1080x1080.svg']);
  });

  it('sends null for a field of the data only', () => {
    form(schema, { people: [row1], group: { tags: [] } }, undefined, { width });
    expect(options('people', 'more')).toEqual([
      'More…',
      'Send null (back to default, or cleared)',
    ]);
    expect(part('group/tags', 'more').hidden).toBe(true);
  });

  it('puts the JSON of a list, or of a row, in the form', () => {
    const built = form(schema, { people: [row1, row1], group: {} }, undefined, {
      width,
    });
    click('people', 'json');
    type(control('people', '[data-part="view"]'), '[{"name":"Z"}]');
    button('Apply the JSON of people').click();
    expect(control<HTMLInputElement>('people/0/name').value).toBe('Z');
    click('people/0', 'json');
    type(control('people/0', '[data-part="view"]'), '{"name":"Y"}');
    button('Apply the JSON of row 1').click();
    expect(sent(built).people).toEqual([{ name: 'Y' }]);
    expect(row('people/0').matches('.card, .table-row')).toBe(true);
  });
});

describe.each(layouts)('undo, $name', ({ width }) => {
  const pictures = gdd.object({
    people: gdd.list(gdd.object({ photo: gdd.imagePath() }), {
      examples: [[{ photo: 'x.png' }]],
    }),
    title: gdd.singleLine(),
  });
  const value = {
    people: [{ photo: 'a.png' }, { photo: 'b.png' }],
    title: 'T',
  };

  it.each<[string, () => void]>([
    ['Row 1 removed', () => click('people/0', 'remove')],
    ['Row 2 moved up', () => click('people/1', 'up')],
    ['Row 1 moved down', () => click('people/0', 'down')],
    ['Row 1 duplicated', () => click('people/0', 'duplicate')],
    ['Row 3 added', () => button('Add a row to people').click()],
    ['people unset', () => button('Unset people').click()],
    ['people set to null', () => pick(part('people', 'more') as never, 'null')],
    [
      'The example put in people',
      () => pick(part('people', 'example') as never, '0'),
    ],
    [
      'The picture put in people',
      () => pick(part('people', 'placeholder') as never, '800x450'),
    ],
  ])('%s', (message, act) => {
    const onChange = vi.fn<(kind: ChangeKind) => void>();
    const built = form(pictures, value, onChange, { width });
    act();
    expect(sent(built)).not.toEqual(value);
    expect(status()).toBe(`${message}. Undo`);
    onChange.mockClear();
    button('Undo').click();
    expect(sent(built)).toEqual(value);
    expect(onChange.mock.calls).toEqual([['structure']]);
    expect(status()).toBe('Undone');
    expect(button('Undo')).toBeUndefined();
  });

  it('brings back what was half typed and what was open', () => {
    const built = form(team, squad);
    type(control('players/0/rank'), '1e');
    toggle('players/2');
    click('players/0', 'remove');
    expect(withheld(built)).toEqual([]);
    button('Undo').click();
    expect(control<HTMLInputElement>('players/0/rank').value).toBe('1e');
    expect(withheld(built)).toHaveLength(1);
    expect(isOpen('players/2')).toBe(false);
  });

  it('of an Apply shows the JSON again, with its edits', () => {
    const built = form(pictures, value, undefined, { width });
    click('people', 'json');
    type(control('people', '[data-part="view"]'), '[]');
    button('Apply the JSON of people').click();
    expect(sent(built)).toEqual({ ...value, people: [] });
    expect(status()).toBe('The JSON of people applied. Undo');
    button('Undo').click();
    expect(
      control<HTMLTextAreaElement>('people', '[data-part="view"]').value
    ).toBe('[]');
    button('Cancel the JSON of people').click();
    expect(sent(built)).toEqual(value);
  });

  it('of an Update that applied JSON with edits shows them again', () => {
    const onChange = vi.fn<(kind: ChangeKind) => void>();
    const built = form(pictures, value, onChange, { width });
    click('people', 'json');
    type(control('people', '[data-part="view"]'), '[]');
    expect(built.read({ apply: false })).toMatchObject({
      send: { title: 'T' },
      withheld: [{ name: 'people' }],
    });
    expect(built.read({ apply: true })).toEqual({
      send: { ...value, people: [] },
      withheld: [],
    });
    // The answer to it is said beside.
    built.say('Update: 200');
    built.refresh();
    expect(status()).toBe('The JSON of people applied. Undo Update: 200');
    onChange.mockClear();
    button('Undo').click();
    expect(onChange.mock.calls).toEqual([['structure']]);
    expect(built.record().value).toEqual(value);
    expect(
      control<HTMLTextAreaElement>('people', '[data-part="view"]').value
    ).toBe('[]');
    button('Cancel the JSON of people').click();
    expect(sent(built)).toEqual(value);
    // Nothing to apply, nothing to undo.
    built.read({ apply: true });
    expect(button('Undo')).toBeUndefined();
  });

  it('is for the last change only', () => {
    const built = form(team, squad);
    click('sizes/0', 'remove');
    click('sizes/0', 'remove');
    button('Undo').click();
    expect(sent(built).sizes).toEqual([2, 3]);
  });

  it('ends with the next edit, not with an answer or a view', () => {
    const built = form(team, squad);
    click('sizes/0', 'remove');
    built.say('Update: 200');
    built.refresh();
    toggle('players/0');
    expect(status()).toBe('Row 1 removed. Undo Update: 200');
    type(control('title'), 'B');
    expect(status()).toBe('Update: 200');
    expect(button('Undo')).toBeUndefined();
    expect(sent(built).sizes).toEqual([2, 3]);
  });

  it('gives the focus back to where it was', () => {
    form(team, squad);
    const remove = part('sizes/1', 'remove');
    remove.focus();
    remove.click();
    button('Undo').click();
    expect(focus()).toBe(part('sizes/1', 'remove'));
  });
});

describe('a choice of any of the options', () => {
  const schema = gdd.object({
    days: gdd.selectMultiple(['mon', 'tue', 'wed'], {
      labels: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday' },
    }),
  });
  const boxes = () => [
    ...row('days').querySelectorAll<HTMLInputElement>('input'),
  ];

  it('gets its JSON with the first box ticked', () => {
    const built = form(
      gdd.object({ days: Type.Optional(schema.properties.days) }),
      {}
    );
    expect(part('days', 'json').hidden).toBe(true);
    boxes()[1]!.click();
    expect(part('days', 'json').hidden).toBe(false);
    click('days', 'json');
    type(control('days', '[data-part="view"]'), '["wed"]');
    button('Apply the JSON of days').click();
    expect(sent(built)).toEqual({ days: ['wed'] });
    button('Unset days').click();
    expect(part('days', 'json').hidden).toBe(true);
  });

  it('has a box for each, and keeps the order of those that stay', () => {
    const built = form(schema, { days: ['wed', 'mon'] });
    expect(boxes().map((box) => text(box.closest('label')!))).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
    ]);
    expect(boxes().map((box) => box.checked)).toEqual([true, false, true]);
    boxes()[1]!.click();
    expect(sent(built)).toEqual({ days: ['wed', 'mon', 'tue'] });
    boxes()[0]!.click();
    expect(sent(built)).toEqual({ days: ['wed', 'tue'] });
    boxes()[0]!.click();
    expect(sent(built)).toEqual({ days: ['wed', 'tue', 'mon'] });
  });

  it.each([
    [['mon', 'sun'], 'Not all options'],
    [['mon', 'mon'], 'An option more than once'],
    ['mon', 'Not a list'],
  ])('shows %j as JSON', (days, why) => {
    const built = form(schema, { days });
    expect(text(row('days'))).toContain(`${why}: edited as JSON`);
    expect(sent(built)).toEqual({ days });
  });
});
