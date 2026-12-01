import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { expect, test } from 'vitest';

// The export walk, which only a non-real-time load imports
// (docs/pages/tempo-graphics.html, "What loads when"): a static import of it
// from any other module puts it in what every graphic loads. So does a value
// import of core's planner entry, `@taktful/core/plan`, which only the walk may
// import. `verbatimModuleSyntax` keeps `import { type X }` as
// `import './x.ts'`, so the test reads the statements as Rolldown parses them,
// not as TypeScript erases them.

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const exportOnly = [join(src, 'export.ts')];
/** Core's planner entry: forbidden as exportOnly is, but in export.ts. */
const corePlan = '@taktful/core/plan';
/** The package's entries, as package.json's `exports` names them. */
const entries: Record<string, string> = {
  '@taktful/tempo-adapter': join(src, 'index.ts'),
};

/** A specifier resolved as Vite resolves it in this package. */
function resolveSpecifier(from: string, specifier: string): string | undefined {
  if (specifier in entries) return entries[specifier];
  if (!specifier.startsWith('.')) return undefined;
  const path = resolve(dirname(from), specifier);
  const candidates = [
    path,
    `${path}.ts`,
    path.replace(/\.js$/, '.ts'),
    join(path, 'index.ts'),
  ];
  return candidates.find((c) => c.endsWith('.ts') && existsSync(c)) ?? path;
}

/**
 * The value imports and re-exports of the export walk, and of core's
 * planner entry, in `code` (the file
 * at `file`), by line: side-effect imports, `import { type X }`,
 * `import {}`, `export *` and `export { type X } from` included;
 * `import type`, `export type … from` and a dynamic `import()` left out.
 */
function staticEdges(file: string, code: string) {
  const { program, errors } = parseSync(file, code, { lang: 'ts' });
  if (errors.length > 0) throw new Error(`${file}: ${errors[0]!.message}`);
  const found: { line: number; specifier: string }[] = [];
  for (const node of program.body) {
    const value =
      (node.type === 'ImportDeclaration' && node.importKind === 'value') ||
      ((node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
        node.source &&
        node.exportKind === 'value');
    if (!value || !('source' in node) || !node.source) continue;
    const specifier = String(node.source.value);
    const target = resolveSpecifier(file, specifier);
    if (specifier === corePlan || (target && exportOnly.includes(target))) {
      const line = code.slice(0, node.start).split('\n').length;
      found.push({ line, specifier });
    }
  }
  return found;
}

test('only a non-real-time load imports the export walk', () => {
  // The detector first, on each form.
  const sample = [
    "import './export.ts';",
    "import { type NonRealTime } from './export.ts';",
    "import {} from './export';",
    "export * from './export.ts';",
    "export { type NonRealTime as N } from './export';",
    'import {',
    '  nonRealTime,',
    "} from './export.js';",
    "import type { NonRealTime as Q } from './export.ts';",
    "export type { NonRealTime as R } from './export.ts';",
    "export type * from './export.ts';",
    "const exported = import('./export.ts');",
    "import { refusal } from './common.ts';",
    "import { statesFrom } from '@taktful/core/plan';",
    "export { planSchedule } from '@taktful/core/plan';",
    "import { type Planner } from '@taktful/core/animator';",
    "import type { Plan } from '@taktful/core/plan';",
  ].join('\n');
  expect(staticEdges(join(src, 'sample.ts'), sample)).toEqual([
    { line: 1, specifier: './export.ts' },
    { line: 2, specifier: './export.ts' },
    { line: 3, specifier: './export' },
    { line: 4, specifier: './export.ts' },
    { line: 5, specifier: './export' },
    { line: 6, specifier: './export.js' },
    { line: 14, specifier: '@taktful/core/plan' },
    { line: 15, specifier: '@taktful/core/plan' },
  ]);

  // Then every other module of the package, in src/ and below.
  const modules = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(src, name))
    .filter((file) => !exportOnly.includes(file));
  expect(modules.map((file) => file.slice(src.length + 1)).sort()).toEqual([
    'common.ts',
    'index.ts',
    'tempo.ts',
  ]);
  const edges = modules.flatMap((file) =>
    staticEdges(file, readFileSync(file, 'utf8')).map(
      ({ line, specifier }) =>
        `${file.slice(src.length + 1)}:${line} ${specifier}`
    )
  );
  expect(edges).toEqual([]);
});
