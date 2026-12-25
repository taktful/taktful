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
      })
    ).toEqual({
      value: { a: 1 },
      pending: { '["a"]': '-' },
      views: { '["b"]': { text: '', opened: '' } },
      open: ['["a"]'],
    });
  });
});
