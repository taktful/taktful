import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { expect, test } from 'vitest';

// Core's schedule and planner, which only a non-real-time load imports
// (the controller's import('./schedule.ts') in load(), and
// `@taktful/core/plan`): a static import of them from any other module puts
// them in what every graphic loads. `verbatimModuleSyntax` keeps
// `import { type X }` as `import './x.ts'`, so the test reads the
// statements as Rolldown parses them, not as TypeScript erases them.

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const lazy = ['schedule.ts', 'plan.ts', 'plan-entry.ts'].map((name) =>
  join(src, name)
);
/** The package's entries, as package.json's `exports` names them. */
const entries: Record<string, string> = {
  '@taktful/core': join(src, 'index.ts'),
  '@taktful/core/animator': join(src, 'animator.ts'),
  '@taktful/core/check': join(src, 'check.ts'),
  '@taktful/core/plan': join(src, 'plan-entry.ts'),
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
 * The value imports and re-exports of the lazy modules in `code` (the file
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
    if (target && lazy.includes(target)) {
      const line = code.slice(0, node.start).split('\n').length;
      found.push({ line, specifier });
    }
  }
  return found;
}

test('only a non-real-time load imports the schedule and the planner', () => {
  // The detector first, on each form.
  const sample = [
    "import './schedule.ts';",
    "import { type Schedule } from './schedule.ts';",
    "import {} from './plan';",
    "export * from './plan.ts';",
    "export { type Plan as P } from './plan';",
    'import {',
    '  planSchedule,',
    "} from './plan.js';",
    "import { planSchedule as p } from '@taktful/core/plan';",
    "export { statesFrom } from './plan-entry.ts';",
    "import type { Schedule as Q } from './schedule.ts';",
    "export type { Plan as R } from './plan.ts';",
    "export type * from './plan.ts';",
    "const planner = import('./schedule.ts');",
    "import { resolveTargetStep } from './steps.ts';",
    "import { ok } from '@taktful/core';",
  ].join('\n');
  expect(staticEdges(join(src, 'sample.ts'), sample)).toEqual([
    { line: 1, specifier: './schedule.ts' },
    { line: 2, specifier: './schedule.ts' },
    { line: 3, specifier: './plan' },
    { line: 4, specifier: './plan.ts' },
    { line: 5, specifier: './plan' },
    { line: 6, specifier: './plan.js' },
    { line: 9, specifier: '@taktful/core/plan' },
    { line: 10, specifier: './plan-entry.ts' },
  ]);

  // Then every other module of the package, in src/ and below.
  const modules = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(src, name))
    .filter((file) => !lazy.includes(file));
  expect(modules.map((file) => file.slice(src.length + 1)).sort()).toEqual([
    'animation.ts',
    'animator.ts',
    'check.ts',
    'controller.ts',
    'create.ts',
    'css-ease.ts',
    'data.ts',
    'dom.ts',
    'element.ts',
    'index.ts',
    'protocol.ts',
    'queue.ts',
    'replay.ts',
    'stage.ts',
    'steps.ts',
    'trial.ts',
  ]);
  const edges = modules.flatMap((file) =>
    staticEdges(file, readFileSync(file, 'utf8')).map(
      ({ line, specifier }) =>
        `${file.slice(src.length + 1)}:${line} ${specifier}`
    )
  );
  expect(edges).toEqual([]);
});
