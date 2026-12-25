import { describe, expect, it } from 'vitest';
import { Results } from '../../src/harness/checked.ts';

const event = (revision: number, id: string, ...problems: string[]) => ({
  revision,
  id,
  name: id,
  problems,
  warnings: [`warning ${revision}`],
});
const found = (...problems: string[]) => ({ problems, warnings: [] });

describe('what the dev server found', () => {
  it('is nothing for a graphic not heard of', () => {
    expect(new Results().of('a')).toEqual({ problems: [], warnings: [] });
  });

  it('is of the event when the answer to the fetch is older, for its graphic only', () => {
    const results = new Results();
    expect(results.event(event(4, 'a', 'new'))).toBe(true);
    expect(results.event(event(2, 'b', 'old'))).toBe(true);
    results.snapshot({
      revision: 3,
      graphics: { a: found('old'), b: found('new'), c: found('other') },
    });
    expect(results.of('a')).toMatchObject({
      problems: ['new'],
      warnings: ['warning 4'],
    });
    expect(results.of('b')).toMatchObject(found('new'));
    expect(results.of('c')).toMatchObject(found('other'));
  });

  it('is of the answer when the event is as old, or older', () => {
    const results = new Results();
    results.snapshot({ revision: 3, graphics: { a: found('new') } });
    expect(results.event(event(2, 'a', 'old'))).toBe(false);
    expect(results.event(event(3, 'a', 'old'))).toBe(false);
    expect(results.of('a')).toMatchObject(found('new'));
    expect(results.event(event(4, 'a'))).toBe(true);
    expect(results.of('a').problems).toEqual([]);
  });

  it('drops a graphic the newer answer does not have', () => {
    const results = new Results();
    results.event(event(1, 'gone', 'old'));
    results.snapshot({ revision: 2, graphics: {} });
    expect(results.of('gone').problems).toEqual([]);
  });
});
