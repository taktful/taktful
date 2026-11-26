// Builds the package in the current folder for publishing: dist/ from src/,
// module by module, with tsc and the package's tsconfig.build.json, and the
// files in src/ that are not TypeScript (the vite plugin's harness.css)
// copied beside the JavaScript. The workspace runs from src/; only the
// published package (publishConfig) points at dist/.
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync, rmSync } from 'node:fs';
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
