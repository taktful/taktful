import { GraphicData } from '@taktful/core';
import { gdd, Type } from '@taktful/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nameOrTitle from '../../../../docs/snippets/manifest/name-or-title.ts';
import type { ObjectSchema } from '../../src/harness/form.ts';
import { markOf } from '../../src/harness/form/marks.ts';
import { Sends } from '../../src/harness/sent.ts';

type Data = Record<string, unknown>;

/** A graphic's own data beside what the harness predicts of it. */
function pair(schema: unknown, stored: Data = {}) {
  const graphic = new GraphicData(schema as never);
  let holds = graphic.merge(graphic.defaults, stored).data as Data;
  const sends = Sends.loaded(schema as ObjectSchema, stored);
  let kept: Data = stored;
  return {
    sends,
    held: () => sends.state.held,
    /** An update that is answered at once. */
    update(patch: Data) {
      const call = sends.send(patch);
      const result = graphic.merge(holds as never, patch);
      holds = result.data as Data;
      // As the controller answers: a whole it refuses is a failed call.
      sends.settle(call, !result.kept);
      expect(sends.state.held).toEqual(holds);
      kept = sends.toStore ?? kept;
      return result;
    },
    stored: () => kept,
    /** What the graphic holds after a page reload. */
    reloaded: () => graphic.merge(graphic.defaults, kept).data as Data,
    mark: (key: string, value: unknown) =>
      markOf(sends.state, graphic as never, key, value),
  };
}

const ab = gdd.object({
  a: Type.Optional(gdd.integer()),
  b: Type.Optional(gdd.integer()),
});
const one = gdd.object(
  { x: Type.Optional(gdd.integer()), y: Type.Optional(gdd.integer()) },
  // Not among the options gdd.object() types.
  { maxProperties: 1 } as object
);

describe('what is stored', () => {
  it('a whole the graphic refuses leaves it as it was', () => {
    const p = pair(one, { x: 1 });
    expect(p.update({ y: 2 }).kept).toBe(true);
    expect(p.held()).toEqual({ x: 1 });
    expect(p.stored()).toEqual({ x: 1 });
    expect(p.reloaded()).toEqual({ x: 1 });
    expect(p.mark('y', 2)).toBe('refused');
  });

  it('a constraint over the fields of the docs example, too', () => {
    const p = pair(nameOrTitle.schema);
    p.update({ name: 'Kim' });
    expect(p.update({ name: '', title: '' }).kept).toBe(true);
    expect(p.stored()).toEqual({ name: 'Kim' });
    expect(p.reloaded()).toEqual({ name: 'Kim', title: '' });
    p.update({ name: '', title: 'Dr' });
    expect(p.reloaded()).toEqual({ name: '', title: 'Dr' });
  });

  it('a field it refuses keeps its earlier value, the others are added', () => {
    const p = pair(ab);
    p.update({ a: 7 });
    expect(p.update({ a: 'bad', b: 1 }).refused).toEqual(['a']);
    expect(p.stored()).toEqual({ a: 7, b: 1 });
    expect(p.reloaded()).toEqual({ a: 7, b: 1 });
    expect(p.mark('a', 'bad')).toBe('refused');
    expect(p.mark('a', 'worse')).toBe('not sent');
    expect(p.mark('a', 7)).toBeUndefined();
  });

  it('nothing of a call that failed', () => {
    const { sends, stored } = pair(ab, { a: 1 });
    sends.settle(sends.send({ a: 2 }), false);
    expect(sends.toStore).toBeUndefined();
    expect(sends.state).toMatchObject({ held: { a: 1 }, data: { a: 1 } });
    expect(sends.state.last.get('a')).toEqual({ value: 2, verdict: 'refused' });
    expect(stored()).toEqual({ a: 1 });
  });

  it('a field left out of an update stays', () => {
    const p = pair(
      gdd.object({
        x: Type.Optional(gdd.integer()),
        y: Type.Optional(gdd.integer()),
      })
    );
    p.update({ x: 9, y: 1 });
    p.update({ y: 2 });
    expect(p.mark('y', 2)).toBeUndefined();
    expect(p.reloaded()).toEqual({ x: 9, y: 2 });
  });

  it('an optional field without a default keeps its value over a reset of its sibling', () => {
    const p = pair(
      gdd.object({
        side: gdd.singleLine({ default: 'left' }),
        note: Type.Optional(gdd.singleLine()),
      })
    );
    p.update({ side: 'right', note: 'n' });
    // Reset to defaults, then `side` edited: the draft has no `note`.
    p.update({ side: 'up' });
    expect(p.reloaded()).toEqual({ side: 'up', note: 'n' });
    // Null clears it, and after a reload too.
    p.update({ note: null });
    expect(p.stored()).toEqual({ side: 'up', note: null });
    expect(p.reloaded()).toEqual({ side: 'up' });
  });

  it('leaves out what an edited schema refuses once an update succeeds, not before', () => {
    const p = pair(ab, { a: 'old', b: 1 });
    expect(p.held()).toEqual({ b: 1 });
    expect(p.sends.state.data).toEqual({ b: 1 });
    expect(p.stored()).toEqual({ a: 'old', b: 1 });
    p.sends.settle(p.sends.send({ b: 3 }), false);
    expect(p.sends.toStore).toBeUndefined();
    p.update({ b: 2 });
    expect(p.stored()).toEqual({ b: 2 });
  });

  it('leaves it out after an update that succeeds with nothing taken, too', () => {
    for (const patch of [{}, { b: 'bad' }]) {
      const p = pair(ab, { a: 'old', b: 1 });
      p.update(patch);
      expect(p.stored()).toEqual({ b: 1 });
      expect(p.reloaded()).toEqual({ b: 1 });
    }
  });
});

describe('the order of calls', () => {
  it('a newer call that fails at once does not take away an older success', () => {
    const { sends, mark } = pair(ab);
    const a = sends.send({ a: 1 });
    const b = sends.send({ a: 2, b: 2 });
    expect(mark('a', 2)).toBe('sending');
    sends.settle(b, false);
    expect(sends.state.held).toEqual({});
    expect(mark('b', 2)).toBe('refused');
    sends.settle(a, true);
    expect(sends.state).toMatchObject({ held: { a: 1 }, data: { a: 1 } });
    expect(sends.toStore).toEqual({ a: 1 });
    expect(mark('a', 2)).toBe('refused');
    expect(mark('a', 1)).toBeUndefined();
  });

  it('two that succeed in the opposite order count in the order sent', () => {
    const { sends } = pair(ab);
    const first = sends.send({ a: 1, b: 1 });
    const second = sends.send({ a: 2 });
    sends.settle(second, true);
    expect(sends.state.held).toEqual({ a: 2 });
    sends.settle(first, true);
    expect(sends.state).toMatchObject({
      held: { a: 2, b: 1 },
      data: { a: 2, b: 1 },
    });
  });
});

describe('marks after an update', () => {
  it('are gone for a null, an object given its defaults and a "5" converted', () => {
    const schema = gdd.object({
      n: gdd.integer({ default: 3 }),
      o: gdd.object({
        a: gdd.integer(),
        in: Type.Optional(gdd.object({ b: gdd.integer({ default: 2 }) })),
      }),
      c: gdd.integer(),
      gone: Type.Optional(gdd.singleLine()),
    });
    const p = pair(schema, { n: 5, gone: 'x' });
    const patch = { n: null, o: { in: {}, a: 1 }, c: '5', gone: null };
    for (const [key, value] of Object.entries(patch)) {
      expect(p.mark(key, value), key).toBe('not sent');
    }
    p.update(patch);
    for (const [key, value] of Object.entries(patch)) {
      expect(p.mark(key, value), key).toBeUndefined();
    }
    expect(p.held()).toEqual({ n: 3, o: { a: 1, in: { b: 2 } }, c: 5 });
  });

  it('are not there for defaults that break their schema, untouched', () => {
    const p = pair(gdd.object({ t: gdd.singleLine({ minLength: 1 }) }));
    expect(p.held()).toEqual({ t: '' });
    expect(p.mark('t', '')).toBeUndefined();
  });

  it('are not there for fields the schema does not declare', () => {
    const p = pair(ab);
    // Unknown: the form says "ignored" of it.
    expect(p.mark('v_x', 1)).toBeUndefined();
  });

  it('say of what the load refused that it was', () => {
    const p = pair(ab, { a: 'old', b: 1 });
    expect(p.mark('a', 'old')).toBe('refused');
    expect(p.mark('a', 'older')).toBe('not sent');
    expect(p.mark('b', 1)).toBeUndefined();
  });
});

describe('in non-real time', () => {
  const load = (schema: unknown, data: Data, send: Data) =>
    Sends.loadedWith(schema as ObjectSchema, data, send);

  it('stores the sent fields the load took over what was stored', () => {
    const sends = load(ab, { a: 7 }, { a: 'bad', b: 1 });
    // The candidate replaces `a`, so the load has none.
    expect(sends.state.held).toEqual({ b: 1 });
    expect(sends.toStore).toEqual({ a: 7, b: 1 });
    expect(sends.state.last.get('a')!.verdict).toBe('refused');
    expect(sends.state.last.get('b')!.verdict).toBe('taken');
    expect(sends.state.note).toContain('shows {"a":7,"b":1}');
  });

  it('stores nothing of a whole the load refuses', () => {
    const sends = load(one, { x: 1 }, { y: 2 });
    expect(sends.state.held).toEqual({});
    expect(sends.toStore).toEqual({ x: 1 });
    expect(sends.state.data).toEqual({ x: 1 });
    expect(sends.state.last.get('y')!.verdict).toBe('refused');
  });

  it('keeps what was stored when the fields taken do not load with it', () => {
    const sends = load(one, { x: 1 }, { x: 'bad', y: 2 });
    expect(sends.state.held).toEqual({ y: 2 });
    expect(sends.state.data).toEqual({ x: 1 });
    expect(sends.toStore).toBeUndefined();
    expect(sends.state.note).toContain('shows {"x":1}');
    expect(sends.state.note).toContain('Reload with data shows this one again');
  });
});

describe('the state', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is the same object, with nothing merged again, until a call is sent or answered', () => {
    const { sends } = pair(ab, { a: 1 });
    const seen = new Set([sends.state]);
    const merge = vi.spyOn(GraphicData.prototype, 'merge');
    const isKept = () => {
      const { state } = sends;
      merge.mockClear();
      expect(sends.state).toBe(state);
      expect(merge).not.toHaveBeenCalled();
      expect(seen.has(state)).toBe(false);
      seen.add(state);
      return state;
    };
    const first = sends.send({ a: 2 });
    const sent = isKept();
    expect(sent).toMatchObject({ held: { a: 1 }, data: { a: 1 } });
    expect(sent.last.get('a')?.verdict).toBe('in flight');
    sends.settle(first, true);
    const taken = isKept();
    expect(taken).toMatchObject({ held: { a: 2 }, data: { a: 2 } });
    expect(taken.last.get('a')?.verdict).toBe('taken');
    const second = sends.send({ a: 3 });
    isKept();
    sends.settle(second, false);
    const refused = isKept();
    expect(refused).toMatchObject({ held: { a: 2 }, data: { a: 2 } });
    expect(refused.last.get('a')?.verdict).toBe('refused');
  });

  it('loses its note once what the graphic holds loads on its own', () => {
    const sends = Sends.loadedWith(
      one as unknown as ObjectSchema,
      { x: 1 },
      { x: 'bad', y: 2 }
    );
    expect(sends.state.note).toContain('shows {"x":1}');
    sends.settle(sends.send({ x: 3, y: null }), true);
    expect(sends.state).toMatchObject({ held: { x: 3 }, note: undefined });
  });
});

describe('without a graphic', () => {
  it('nothing is held, and a failed load is said', () => {
    const none = Sends.none(ab as unknown as ObjectSchema, { a: 1 });
    expect(none.state).toMatchObject({ data: { a: 1 }, note: undefined });
    expect(none.state.held).toBeUndefined();
    const failed = Sends.none(
      ab as unknown as ObjectSchema,
      { a: 1 },
      { failed: true }
    );
    expect(failed.state.note).toBe('The graphic is not loaded');
    // Loaded with an error, so it is there to call: what it takes is stored,
    // what it holds is still not known.
    failed.settle(failed.send({ b: 2 }), true);
    expect(failed.state.held).toBeUndefined();
    expect(failed.toStore).toEqual({ a: 1, b: 2 });
  });
});
