import { describe, expect, it } from 'vitest';
import {
  asRecord,
  Draft,
  freshRecord,
  getAt,
  jsonEqual,
  pathKey,
  removeAt,
  setAt,
} from '../../src/harness/form/model.ts';

const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;
const HOSTILE = ['__proto__', 'constructor', 'a"b', 'a.b', '', '0', ' '];

describe('paths', () => {
  it('sets, gets and removes keys of any name, in place, without changing the value given', () => {
    for (const key of HOSTILE) {
      const before = { [key === 'x' ? 'y' : 'x']: 1 };
      expect(getAt(before, [key]), key).toBeUndefined();
      const set = setAt(before, [key, 'in'], 2);
      expect(before, key).toEqual({ x: 1 });
      expect(Object.getPrototypeOf(set), key).toBe(Object.prototype);
      expect(Object.keys(set as object).includes(key), key).toBe(true);
      expect(getAt(set, [key, 'in']), key).toEqual({ value: 2 });
      expect(JSON.stringify(removeAt(set, [key])), key).toBe('{"x":1}');
    }
  });

  it('keeps the order of the keys, and puts a new one last', () => {
    const value = parse('{"b":1,"__proto__":2,"a":{"y":1,"x":2}}');
    expect(JSON.stringify(setAt(value, ['b'], 3))).toBe(
      '{"b":3,"__proto__":2,"a":{"y":1,"x":2}}'
    );
    expect(JSON.stringify(setAt(value, ['a', 'z'], 3))).toBe(
      '{"b":1,"__proto__":2,"a":{"y":1,"x":2,"z":3}}'
    );
  });

  it('writes in a list', () => {
    const value = { rows: [{ a: 1 }, { a: 2 }] };
    expect(setAt(value, ['rows', 1, 'a'], 3)).toEqual({
      rows: [{ a: 1 }, { a: 3 }],
    });
    expect(removeAt(value, ['rows', 0])).toEqual({ rows: [{ a: 2 }] });
  });
});

describe('jsonEqual', () => {
  it('compares without regard to the order of keys, and of nothing else', () => {
    expect(jsonEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(jsonEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(jsonEqual({ toString: 1 }, { x: 1 })).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual('5', 5)).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
  });
});

describe('Draft', () => {
  it('tells a key that is not there from any value', () => {
    const draft = new Draft(
      freshRecord({ a: '', b: false, c: null, d: undefined })
    );
    for (const key of ['a', 'b', 'c', 'd']) expect(draft.has([key])).toBe(true);
    expect(draft.has(['e'])).toBe(false);
    expect(draft.has(['toString'])).toBe(false);
    draft.unset(['a']);
    expect(draft.has(['a'])).toBe(false);
  });

  it('keeps the value while text is pending, until it is set', () => {
    const draft = new Draft(freshRecord({ size: 5 }));
    draft.setPending(['size'], '1e');
    expect(draft.value).toEqual({ size: 5 });
    expect(draft.pending(['size'])).toBe('1e');
    draft.set(['size'], 1000);
    expect(draft.pending(['size'])).toBeUndefined();
    expect(draft.value).toEqual({ size: 1000 });
  });

  it('gives what is beside the draft by path, and takes it back', () => {
    for (const key of HOSTILE) {
      const draft = new Draft(freshRecord({ [key]: {} }));
      draft.setPending([key, 'n'], '-');
      draft.setOpen([key], true);
      draft.openView(['v', key]);
      draft.editView(['v', key], '{');
      const record = parse(JSON.stringify(draft.record()));
      expect(record).toMatchObject({
        pending: { [pathKey([key, 'n'])]: '-' },
        views: { [pathKey(['v', key])]: { text: '{', opened: '' } },
        open: [pathKey([key])],
      });
      const again = new Draft(asRecord(record)!);
      expect(again.pending([key, 'n'])).toBe('-');
      expect(again.isOpen([key])).toBe(true);
      expect(again.view(['v', key])?.text).toBe('{');
      expect(again.record()).toEqual(record);
    }
  });

  it('lists what is pending at and below a path, not beside it', () => {
    const draft = new Draft(freshRecord({}));
    draft.setPending(['a', 'x'], '-');
    draft.setPending(['ab'], '-');
    expect(draft.pendingUnder(['a'])).toEqual([['a', 'x']]);
    expect(draft.pendingUnder(['ab'])).toEqual([['ab']]);
    expect(draft.pendingUnder([])).toHaveLength(2);
    draft.set(['a'], {});
    expect(draft.pendingUnder([])).toEqual([['ab']]);
  });

  it('keeps pending text aside while a view is open; Apply drops it', () => {
    const draft = new Draft(freshRecord({ a: { n: 1 } }));
    draft.setPending(['a', 'n'], '1e');
    draft.openView(['a']);
    expect(draft.underView(['a', 'n'])).toBe(true);
    expect(draft.underView(['a'])).toBe(false);
    draft.closeView(['a']);
    expect(draft.pending(['a', 'n'])).toBe('1e');

    draft.openView(['a']);
    draft.editView(['a'], '{"n":2}');
    expect(draft.editsUnder([])).toEqual([['a']]);
    expect(draft.value).toEqual({ a: { n: 1 } });
    expect(draft.applyView(['a'])).toBe(true);
    expect(draft.value).toEqual({ a: { n: 2 } });
    expect(draft.pendingUnder([])).toEqual([]);
    // Still open, and Cancel now goes back to what was applied.
    expect(draft.view(['a'])).toEqual({ text: '{"n":2}', opened: '{"n":2}' });
  });

  describe('rows', () => {
    const path = ['a"b', 1, 'rows'];
    const start = () => {
      const draft = new Draft(
        freshRecord({ 'a"b': [0, { rows: ['a', 'b', 'c', 'd'] }] })
      );
      // Each row has its own text, view and state beside the draft.
      for (let i = 0; i < 4; i++) {
        draft.setPending([...path, i], `text ${i}`);
        draft.openView([...path, i, 'in']);
        draft.editView([...path, i, 'in'], `view ${i}`);
        draft.setOpen([...path, i], i % 2 === 0, i % 2 !== 0);
      }
      return draft;
    };
    /** What is at each row, by the number it began with. */
    const beside = (draft: Draft) =>
      draft
        .rows(path)
        .map((_, i) => [
          draft.pending([...path, i])?.at(-1),
          draft.view([...path, i, 'in'])?.text.at(-1),
        ]);
    const both = (order: (number | undefined)[]) =>
      order.map((i) => (i === undefined ? [i, i] : [`${i}`, `${i}`]));

    it.each<[string, (draft: Draft) => void, string, (number | undefined)[]]>([
      ['a row down', (d) => d.moveRow(path, 0, 2), 'b c a d', [1, 2, 0, 3]],
      ['a row up', (d) => d.moveRow(path, 3, 1), 'a d b c', [0, 3, 1, 2]],
      [
        'a row to its place',
        (d) => d.moveRow(path, 1, 1),
        'a b c d',
        [0, 1, 2, 3],
      ],
      ['a row out', (d) => d.removeRow(path, 1), 'a c d', [0, 2, 3]],
      [
        'a row in',
        (d) => d.insertRow(path, 1, 'x'),
        'a x b c d',
        [0, undefined, 1, 2, 3],
      ],
    ])('%s: what is beside the draft goes with it', (_, act, rows, order) => {
      const draft = start();
      const before = draft.value;
      act(draft);
      expect(draft.rows(path).join(' ')).toBe(rows);
      expect(before).toEqual({ 'a"b': [0, { rows: ['a', 'b', 'c', 'd'] }] });
      expect(beside(draft)).toEqual(both(order));
      // By its new path in storage too, and nothing else is left there.
      const record = parse(JSON.stringify(draft.record()));
      const again = new Draft(asRecord(record)!);
      expect(beside(again)).toEqual(both(order));
      expect(again.record()).toEqual(record);
      const kept = order.filter((i) => i !== undefined);
      expect(again.pendingUnder([])).toHaveLength(kept.length);
      order.forEach((i, at) => {
        if (i === undefined) return;
        const row = [...path, at];
        // Rows 1 and 3 are closed, 0 and 2 open, against either default.
        expect(again.isOpen(row, i % 2 !== 0)).toBe(i % 2 === 0);
      });
    });

    it('keeps following a row that is moved and edited again', () => {
      const draft = start();
      draft.moveRow(path, 0, 1);
      draft.setPending([...path, 1], 'again 0');
      draft.moveRow(path, 1, 3);
      draft.removeRow(path, 0);
      expect(beside(draft)).toEqual(both([2, 3, 0]));
      expect(draft.pending([...path, 2])).toBe('again 0');
    });

    it('makes a list that is not set, and has no rows for one', () => {
      const draft = new Draft(freshRecord({ a: {} }));
      expect(draft.rows(['a', 'b'])).toEqual([]);
      draft.insertRow(['a', 'b'], 0, 1);
      expect(draft.value).toEqual({ a: { b: [1] } });
    });
  });

  it('keeps whether a node is open only where that is not its default', () => {
    const draft = new Draft(freshRecord({}));
    draft.setOpen(['a'], true, true);
    draft.setOpen(['b'], false, true);
    draft.setOpen(['c'], true);
    expect(draft.record()).toMatchObject({
      open: [pathKey(['c'])],
      closed: [pathKey(['b'])],
    });
    expect(draft.isOpen(['a'], true)).toBe(true);
    expect(draft.isOpen(['b'], true)).toBe(false);
    draft.setOpen(['b'], true, true);
    expect(draft.record().closed).toEqual([]);
  });

  it('knows what the user has changed, also back to what it was', () => {
    const value = { a: '', b: { c: 1, d: [1, 2] }, e: 1, l: [{ n: 1 }] };
    let draft = new Draft(freshRecord(value));
    const edited = () => draft.record().edited.map((key) => JSON.parse(key));
    expect(edited()).toEqual([]);
    draft.set(['a'], 'x');
    draft.set(['a'], '');
    expect(edited()).toEqual([['a']]);
    // The JSON of the whole: what differs in it.
    draft.set([], { ...value, b: { c: 1, d: [1, 3], x: 1 }, l: [] });
    expect(edited()).toEqual([['a'], ['b', 'd', 1], ['b', 'x'], ['l']]);
    expect(draft.wasEdited(['b'])).toBe(true);
    expect(draft.wasEdited(['b', 'c'])).toBe(false);
    expect(draft.wasEdited(['b', 'd', 0])).toBe(false);
    draft.unset(['e']);
    expect(draft.wasEdited(['e'])).toBe(true);

    // Goes with its row.
    draft = new Draft(freshRecord({ l: [{ n: 1 }, { n: 2 }, { n: 3 }] }));
    draft.setPending(['l', 1, 'n'], '-');
    draft.moveRow(['l'], 1, 2);
    expect(edited()).toEqual([['l', 2, 'n'], ['l']]);
    draft = new Draft(asRecord(JSON.parse(JSON.stringify(draft.record())))!);
    expect(draft.wasEdited(['l', 2])).toBe(true);
    expect(draft.wasEdited(['l', 1])).toBe(false);
    draft.removeRow(['l'], 2);
    expect(edited()).toEqual([['l']]);
  });

  it('applies the JSON of the whole only when it is an object', () => {
    const draft = new Draft(freshRecord({ a: 1 }));
    draft.openView([]);
    for (const text of ['', '{', '[]', 'null', '1', '"x"']) {
      draft.editView([], text);
      expect(draft.applyView([]), text).toBe(false);
    }
    expect(draft.value).toEqual({ a: 1 });
    draft.editView([], '{"b":null}');
    expect(draft.applyView([])).toBe(true);
    expect(draft.value).toEqual({ b: null });
  });
});

describe('asRecord', () => {
  it('takes only what a form can have stored', () => {
    for (const bad of [undefined, null, [], {}, { value: [] }, 'x']) {
      expect(asRecord(bad)).toBeUndefined();
    }
    expect(
      asRecord({
        value: { a: 1 },
        pending: { oops: '1', '["a"]': '-', '["b"]': 3, '[{}]': '-' },
        views: { '["a"]': { text: 'x' }, '["b"]': { text: '', opened: '' } },
        open: ['["a"]', 'x', 3],
        closed: ['["b"]', 'x'],
        edited: ['["a",0]', '[{}]'],
      })
    ).toEqual({
      value: { a: 1 },
      pending: { '["a"]': '-' },
      // Not in a record stored before there was one.
      pasted: [],
      views: { '["b"]': { text: '', opened: '' } },
      open: ['["a"]'],
      closed: ['["b"]'],
      edited: ['["a",0]'],
    });
    const pasted = ['["a"]', 'x', 3];
    expect(asRecord({ value: {}, pasted })?.pasted).toEqual(['["a"]']);
  });
});
