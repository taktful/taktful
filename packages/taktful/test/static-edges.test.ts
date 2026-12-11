import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { expect, test } from 'vitest';

// taktful holds no code, so its modules are re-exports and nothing else,
// and each re-exports only the entries a table here gives it. So the main
// entry, which real time loads, cannot reach core's planner
// (`@taktful/core/plan`), the manifest helpers (`@taktful/schema`, which
// bring TypeBox) or the plugin (Node), in any form: `export *`, an inline
// `type`, which `verbatimModuleSyntax` keeps as a bare import, or a
// side-effect import, which is not a re-export at all.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');

/** Per module in src/, the specifiers it may re-export from, exactly. */
const allowed: Record<string, string[]> = {
  'index.ts': [
    '@taktful/core',
    '@taktful/tempo-adapter',
    '@taktful/tempo',
    '@taktful/tempo/media',
  ],
  'plan.ts': ['@taktful/core/plan'],
  'schema.ts': ['@taktful/schema'],
  'split.ts': ['@taktful/tempo/split'],
  'shader.ts': ['@taktful/tempo/shader'],
  'path.ts': ['@taktful/tempo/path'],
  'text.ts': ['@taktful/tempo/text'],
  'motion.ts': ['@taktful/tempo/motion'],
  'ease.ts': ['@taktful/tempo/ease'],
  'vite.ts': ['@taktful/vite'],
  'testing.ts': ['@taktful/vite/testing'],
  'conformance.ts': ['@taktful/vite/conformance'],
  'soak.ts': ['@taktful/vite/soak'],
};

/**
 * The specifiers `code` (the file at `file`) re-exports from, in order,
 * and every statement that is not a re-export (`export * from`,
 * `export { … } from`, `export type … from`), by line.
 */
function reexports(file: string, code: string) {
  const { program, errors } = parseSync(file, code, { lang: 'ts' });
  if (errors.length > 0) throw new Error(`${file}: ${errors[0]!.message}`);
  const specifiers: string[] = [];
  const others: string[] = [];
  for (const node of program.body) {
    const line = code.slice(0, node.start).split('\n').length;
    if (
      (node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source
    ) {
      specifiers.push(String(node.source.value));
    } else {
      others.push(`${file.slice(root.length + 1)}:${line} ${node.type}`);
    }
  }
  return { specifiers, others };
}

test('every module only re-exports the entries its table names', () => {
  // The detector first, on each form.
  const sample = [
    "export * from 'a';",
    "export { x, type Y } from 'b';",
    "export type { Z } from 'c';",
    "export type * from 'd';",
    "export * as ns from 'e';",
    "import 'f';",
    "import { g } from 'g';",
    "import type { H } from 'h';",
    'export { g };',
    'export const i = 1;',
    'export default 1;',
    "const j = import('j');",
  ].join('\n');
  expect(reexports(join(src, 'sample.ts'), sample)).toEqual({
    specifiers: ['a', 'b', 'c', 'd', 'e'],
    others: [
      'src/sample.ts:6 ImportDeclaration',
      'src/sample.ts:7 ImportDeclaration',
      'src/sample.ts:8 ImportDeclaration',
      'src/sample.ts:9 ExportNamedDeclaration',
      'src/sample.ts:10 ExportNamedDeclaration',
      'src/sample.ts:11 ExportDefaultDeclaration',
      'src/sample.ts:12 VariableDeclaration',
    ],
  });

  // Then every module in src/ and below.
  const modules = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .sort();
  expect(modules).toEqual(Object.keys(allowed).sort());
  const others: string[] = [];
  for (const name of modules) {
    const file = join(src, name);
    const found = reexports(file, readFileSync(file, 'utf8'));
    others.push(...found.others);
    expect(found.specifiers, name).toEqual(allowed[name]);
  }
  expect(others).toEqual([]);

  // package.json's exports name exactly these modules, besides itself.
  const { exports } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8')
  ) as { exports: Record<string, string> };
  const { './package.json': manifest, ...entries } = exports;
  expect(manifest).toBe('./package.json');
  expect(
    Object.values(entries)
      .map((path) => path.replace(/^\.\/src\//, ''))
      .sort()
  ).toEqual(modules);
});
