// @vitest-environment happy-dom
import * as core from '@taktful/core';
import { gdd } from '@taktful/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ObjectSchema } from '../../src/harness/form.ts';
import { Sends } from '../../src/harness/sent.ts';
import { control, form, type } from './form-page.ts';

/** What a large form costs, in calls: a time depends on the machine. */

vi.mock('@taktful/core', async (original) => {
  const actual = await original<typeof core>();
  return { ...actual, html: vi.fn(actual.html) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const names = (count: number) =>
  Array.from({ length: count }, (_, i) => `Name ${i + 1}`);

describe('merges of the data', () => {
  const schema = gdd.object({
    title: gdd.singleLine({ default: '' }),
    players: gdd.list(
      gdd.object({ name: gdd.singleLine(), goals: gdd.integer() })
    ),
  });
  /** A form of what the graphic holds, and the merges `act` makes. */
  const open = (rows: number) => {
    const value = {
      title: 'A',
      players: names(rows).map((name) => ({ name, goals: 0 })),
    };
    const sends = Sends.loaded(schema as unknown as ObjectSchema, value);
    const built = form(schema, value, undefined, {
      state: () => sends.state,
      width: () => 5000,
    });
    const merge = vi.spyOn(core.GraphicData.prototype, 'merge');
    const merges = (act: () => void) => {
      merge.mockClear();
      act();
      return merge.mock.calls.length;
    };
    return { built, sends, value, merges };
  };

  it.each([2, 40])(
    'a refresh of %s rows: one, and one more after a send',
    (n) => {
      const { built, sends, value, merges } = open(n);
      // Whether the graphic takes the whole.
      expect(merges(() => built.refresh())).toBe(1);
      sends.settle(sends.send({ title: 'A' }), true);
      expect(merges(() => built.refresh())).toBe(2);
      expect(merges(() => built.refresh())).toBe(1);
      expect(sends.state.held).toEqual(value);
    }
  );

  it.each([2, 40])('a keystroke in a table of %s rows: a few', (n) => {
    const { merges } = open(n);
    const cell = control<HTMLInputElement>('players/1/name');
    expect(cell.closest('table')).not.toBeNull();
    // For the mark of the list, and whether the graphic takes the whole.
    expect(merges(() => type(cell, 'Kim'))).toBe(2);
  });
});

it('html`` is not called for each option of a menu', () => {
  const html = vi.mocked(core.html);
  const calls = (count: number) => {
    const options = names(count);
    const schema = gdd.object({
      name: gdd.select(options, { examples: options }),
    });
    html.mockClear();
    form(schema, { name: 'Name 1' });
    expect(control<HTMLSelectElement>('name').options).toHaveLength(count + 1);
    expect(
      control<HTMLSelectElement>('name', 'select.example').options
    ).toHaveLength(count + 1);
    return html.mock.calls.length;
  };
  expect(calls(200)).toBe(calls(2));
});
