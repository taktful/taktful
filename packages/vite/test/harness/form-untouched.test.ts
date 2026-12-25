// @vitest-environment happy-dom
import { GraphicData } from '@taktful/core';
import { createDefault } from '@taktful/core/check';
import { describe, expect, it } from 'vitest';
import {
  buildForm,
  freshRecord,
  type ObjectSchema,
} from '../../src/harness/form.ts';

interface Manifest {
  schema?: ObjectSchema;
  customActions?: { id: string; schema?: ObjectSchema | null }[];
}
const manifests = import.meta.glob<Manifest>(
  [
    '../../../../examples/*/src/*/manifest.ts',
    '../../../../docs/snippets/manifest/name-or-title.ts',
    '../../e2e/fixture/src/*/manifest.ts',
  ],
  { eager: true, import: 'default' }
);
/** Every schema a form is built for: each graphic's data, and payloads. */
const schemas = Object.entries(manifests).flatMap(([file, manifest]) => {
  const name = file.replace(/^[./]*|\/manifest\.ts$/g, '');
  return [
    { name, kind: 'data' as const, schema: manifest.schema },
    ...(manifest.customActions ?? []).map(({ id, schema }) => ({
      name: `${name} ${id}`,
      kind: 'payload' as const,
      schema: schema ?? undefined,
    })),
  ].filter((s): s is typeof s & { schema: ObjectSchema } => Boolean(s.schema));
});

describe('an untouched form', () => {
  it('has the example and fixture schemas to try', () => {
    expect(schemas.length).toBeGreaterThan(40);
    expect(schemas.some((s) => s.kind === 'payload')).toBe(true);
  });

  it.each(schemas)(
    'sends the data as it is: $name',
    ({ schema, kind }) => {
      const value = createDefault(schema as never) as Record<string, unknown>;
      const { defaults } = new GraphicData(schema as never);
      const text = JSON.stringify(value);
      const form = buildForm(schema, freshRecord(value), () => {}, {
        kind,
        state: () => ({ held: defaults, data: {}, last: new Map() }),
      });
      document.body.replaceChildren(form.element);
      const same = () => {
        for (const apply of [false, true]) {
          const data = form.read({ apply });
          expect(data).toHaveProperty('withheld', []);
          expect('send' in data && JSON.stringify(data.send)).toBe(text);
        }
        expect(JSON.stringify(form.record().value)).toBe(text);
      };
      same();
      expect(form.element.querySelectorAll('.mark:not([hidden])')).toHaveLength(
        0
      );
      // Opening every JSON view, and closing it again, is not an edit.
      const buttons = () =>
        [...form.element.querySelectorAll('button')].filter((b) =>
          /^(JSON of|Cancel) /.test(b.getAttribute('aria-label') ?? '')
        );
      for (let i = 0; i < 20 && buttons()[0]; i++) buttons()[i % 3]?.click();
      same();
      // The longest lists of choices are slow to build here.
    },
    60_000
  );
});
