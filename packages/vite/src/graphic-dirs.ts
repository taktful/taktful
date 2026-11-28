import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The folders under `src/` that hold a graphic, at any depth, relative to
 * `root` with forward slashes (`src/news/lower-third`), sorted. A folder
 * with a `manifest.ts` is a graphic, and the search does not go inside it;
 * `node_modules` and folders whose name starts with a dot are skipped.
 */
export function findGraphicDirs(root: string): string[] {
  const found: string[] = [];
  /** The folders in `dir` to search. */
  const folders = (dir: string) =>
    readdirSync(resolve(root, dir), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name !== 'node_modules' &&
          !entry.name.startsWith('.')
      )
      .map((entry) => `${dir}/${entry.name}`);
  const walk = (dir: string) => {
    if (existsSync(resolve(root, dir, 'manifest.ts'))) found.push(dir);
    else folders(dir).forEach(walk);
  };
  // Not src/ itself: a graphic is a folder in it.
  if (existsSync(resolve(root, 'src'))) folders('src').forEach(walk);
  // By code unit, the same on every system.
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
