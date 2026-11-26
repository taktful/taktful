// Builds the package in the current folder for publishing: dist/ from src/,
// module by module, with tsc and the package's tsconfig.build.json, and the
// files in src/ that are not TypeScript (the vite plugin's harness.css)
// copied beside the JavaScript. The workspace runs from src/; only the
// published package (publishConfig) points at dist/.
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';

rmSync('dist', { recursive: true, force: true });

const tsc = spawnSync('tsc', ['-p', 'tsconfig.build.json'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (tsc.status !== 0) process.exit(tsc.status ?? 1);

for (const entry of readdirSync('src', {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile() || entry.name.endsWith('.ts')) continue;
  const from = join(entry.parentPath, entry.name);
  cpSync(from, join('dist', relative('src', from)));
}

// tsc emits a helper at the top of a module for an import() of a computed
// specifier. The plugin's testing and soak helpers pass functions to
// page.evaluate(), which runs them in the browser without the module's
// scope, so a helper there is a ReferenceError (they use a loader made
// with new Function instead). No package has one elsewhere either.
for (const entry of readdirSync('dist', {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
  const file = join(entry.parentPath, entry.name);
  if (readFileSync(file, 'utf8').includes('__rewriteRelativeImportExtension')) {
    console.error(
      `${file}: tsc wrapped an import() of a computed specifier in its helper`
    );
    process.exit(1);
  }
}
