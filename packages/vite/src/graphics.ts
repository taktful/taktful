import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { idProblem, type GraphicDescriptor } from '@taktful/schema';
import { normalizePath, runnerImport } from 'vite';
import { findGraphicDirs } from './graphic-dirs.ts';
import { outputName } from './output-name.ts';

/**
 * Finding a project's graphics: the plugin's discovery, and the lookup of a
 * graphic's folder by its id that `ografThumbnail()` shares with it. Loads
 * Vite, so `taktful/testing` imports it only where it needs it.
 */

/** A graphic found and its manifest imported. */
export interface GraphicEntry {
  id: string;
  /** The output file name, see outputName(). */
  name: string;
  /** Its folder, absolute, with forward slashes. */
  dir: string;
  manifest: string;
  main: string;
  descriptor: GraphicDescriptor;
  /** The files `manifest.ts` imports, itself included, normalized. */
  dependencies: Set<string>;
}

/**
 * A graphic's `manifest.ts`, imported fresh. Throws when the directory is
 * not a graphic: a file missing, or a default export not from
 * `defineGraphic()`.
 */
export async function importGraphic(
  root: string,
  dir: string
): Promise<GraphicEntry> {
  // Vite ids use forward slashes on every platform.
  const abs = normalizePath(resolve(root, dir));
  const manifest = normalizePath(resolve(abs, 'manifest.ts'));
  const main = normalizePath(resolve(abs, 'graphic.ts'));
  for (const file of [manifest, main]) {
    if (!existsSync(file)) {
      throw new Error(`taktful: ${dir} has no ${file.slice(abs.length + 1)}`);
    }
  }
  const { module, dependencies } = await runnerImport<{
    default: GraphicDescriptor;
  }>(manifest, { root, configFile: false, logLevel: 'error' });
  const descriptor = module.default;
  if (
    typeof descriptor?.id !== 'string' ||
    !descriptor.id ||
    !descriptor.schema
  ) {
    throw new Error(
      `taktful: the default export of ${manifest} is not from defineGraphic()`
    );
  }
  // defineGraphic() refuses such an id; a descriptor written by hand gets
  // here with it.
  const problem = idProblem(descriptor.id);
  if (problem) throw new Error(`taktful: ${manifest}: ${problem}`);
  return {
    id: descriptor.id,
    name: outputName(descriptor.id),
    dir: abs,
    manifest,
    main,
    descriptor,
    dependencies: new Set(
      [manifest, ...dependencies].map((file) => normalizePath(resolve(file)))
    ),
  };
}

/**
 * The graphics in `dirs`, relative to `root`, their manifests imported.
 * Throws for a folder that is not a graphic (see importGraphic()), for two
 * graphics with one id, naming both folders, and for two whose ids give one
 * output file, naming both ids and folders.
 */
export async function loadGraphics(
  root: string,
  dirs: string[]
): Promise<GraphicEntry[]> {
  const entries: GraphicEntry[] = [];
  for (const dir of dirs) {
    const entry = await importGraphic(root, dir);
    checkBeside(root, entries, entry);
    entries.push(entry);
  }
  return entries;
}

/**
 * Throws when `entry` can't be listed beside `entries`: another graphic has
 * its id, naming both folders, or its id gives the same output file as
 * another's, naming both ids and folders.
 */
export function checkBeside(
  root: string,
  entries: readonly GraphicEntry[],
  entry: GraphicEntry
): void {
  /** A graphic's folder as the project names it: src/news/score. */
  const folder = (e: GraphicEntry) => normalizePath(relative(root, e.dir));
  const twin = entries.find((e) => e.id === entry.id);
  if (twin) {
    throw new Error(
      `taktful: two graphics with id "${entry.id}": ${folder(twin)} and ${folder(entry)}`
    );
  }
  // One file for both, on a system that ignores case or once names are
  // made from the ids.
  const clash = entries.find(
    (e) => e.name.toLowerCase() === entry.name.toLowerCase()
  );
  if (clash) {
    throw new Error(
      `taktful: graphics "${clash.id}" (${folder(clash)}) and "${entry.id}" (${folder(entry)}) would both be built as ${entry.name}.mjs; give one another id`
    );
  }
}

/** Per project root, the graphics found under its src/ in this process. */
const discovered = new Map<string, Promise<GraphicEntry[]>>();

/**
 * The folder of the graphic `id`, relative to `root` with forward slashes,
 * for a default file in it: found as the plugin finds graphics by default,
 * every graphic folder under `src/` (findGraphicDirs()) with its manifest
 * imported, and picked by the id the manifest gives, not by the folder's
 * name. `src/<id>` when no graphic has the id. Throws as the plugin does,
 * for a folder that is not a graphic and for two graphics with one id.
 * The graphics are found once per root in a process.
 */
export async function graphicDirOf(id: string, root: string): Promise<string> {
  const key = normalizePath(resolve(root));
  let found = discovered.get(key);
  if (!found) {
    found = loadGraphics(key, findGraphicDirs(key));
    discovered.set(key, found);
  }
  const entry = (await found).find((e) => e.id === id);
  return entry ? normalizePath(relative(key, entry.dir)) : `src/${id}`;
}
