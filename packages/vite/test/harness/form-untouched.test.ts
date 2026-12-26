// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { expectUntouched, schemas } from './untouched.ts';

describe('an untouched form', () => {
  it('has the example and fixture schemas to try', () => {
    expect(schemas.length).toBeGreaterThan(40);
    expect(schemas.some((s) => s.kind === 'payload')).toBe(true);
  });

  it.each(schemas)(
    'sends the data as it is: $name',
    (schema) => expectUntouched(schema, 0),
    // The longest lists of choices are slow to build here.
    600_000
  );
});
