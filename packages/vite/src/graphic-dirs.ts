import { existsSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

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

/**
 * The folder of the graphic `id`, for a default file in it: the graphic
 * folder under `src/` named after the id, at any depth, else `src/<id>`.
 * Throws when more than one folder has that name.
 */
export function graphicDirOf(id: string, root: string): string {
  const named = findGraphicDirs(root).filter((dir) => basename(dir) === id);
  if (named.length > 1) {
    throw new Error(
      `more than one graphic folder is named "${id}": ${named.join(', ')}`
    );
  }
  return named[0] ?? `src/${id}`;
}
