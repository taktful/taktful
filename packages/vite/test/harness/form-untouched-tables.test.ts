// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { itemsOf, type PropertySchema } from '../../src/harness/form/schema.ts';
import { columnCount } from '../../src/harness/form/table.ts';
import { expectUntouched, schemas } from './untouched.ts';

/**
 * In a file of its own, for its own process: happy-dom keeps a gigabyte of
 * the longest form.
 */

/** Whether the form has a table where there is room for one. */
const hasTable = (prop: PropertySchema): boolean =>
  columnCount(prop) > 0 ||
  [itemsOf(prop), ...Object.values(prop.properties ?? {})].some(
    (inner) => inner !== undefined && hasTable(inner)
  );
const withTables = schemas.filter(({ schema }) => hasTable(schema));

describe('an untouched form with its lists as tables', () => {
  it('has schemas to try', () => {
    expect(withTables.length).toBeGreaterThan(3);
  });

  it.each(withTables)(
    'sends the data as it is: $name',
    (schema) => expectUntouched(schema, 5000),
    // The longest form takes 12 s alone, and took 145 s on a loaded machine.
    600_000
  );
});
