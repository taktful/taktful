import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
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
  /**
   * Each file the import read, normalized, with its stamp from just before
   * it was read (as ImportError.loaded).
   */
  loaded: ReadonlyMap<string, string>;
  /**
   * The stamps of the files whose edit has the dev server check the graphic
   * again, as the last check started (fileTimes()).
   */
  seen: Map<string, string>;
}

/**
 * A stamp that matches no file's: a file whose stamp from before a check is
 * not known, so the next comparison checks it again.
 */
export const UNKNOWN = '?';

/**
 * Files up to this size, in bytes, have a hash of their text in their stamp
 * (fileStamp()). Larger ones, such as most thumbnails, keep the time and
 * size alone.
 */
const HASHED_MAX = 256 * 1024;

/**
 * A file's stamp: its modification time and size, and for a file up to
 * HASHED_MAX a hash of its text. On a file system with coarse times (2 s
 * on FAT) an edit within one step that keeps the size keeps the time too,
 * and only the text tells (issue 1, item 139). Hashing the files a page
 * load stamps takes about 10 ms for 200 files of 2 MB; stat alone, under
 * 1 ms. Throws when the file can't be read.
 */
function fileStamp(file: string): string {
  const { mtimeMs, size } = statSync(file);
  if (size > HASHED_MAX) return `${mtimeMs} ${size}`;
  const hash = createHash('sha1').update(readFileSync(file)).digest('base64');
  return `${mtimeMs} ${size} ${hash}`;
}

/**
 * Per file directly in the folder `dir` and per file in `dependencies`, its
 * stamp (fileStamp()): the files whose edit has the dev server check a
 * graphic again. A dependency that is gone is left out. `stats` keeps each file's
 * stamp for one walk over several graphics, so a file they share is read
 * once. Throws when `dir` can't be read.
 */
export function fileTimes(
  dir: string,
  dependencies: Iterable<string>,
  stats = new Map<string, string | null>()
): Map<string, string> {
  const times = new Map<string, string>();
  const add = (file: string) => {
    const stamp = stampOf(file, stats);
    if (stamp !== null) times.set(file, stamp);
  };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile()) add(`${dir}/${entry.name}`);
  }
  for (const file of dependencies) {
    if (!times.has(file)) add(file);
  }
  return times;
}

/** Whether two `fileTimes()` results have the same files and stamps. */
export function sameTimes(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>
): boolean {
  if (a.size !== b.size) return false;
  for (const [file, stamp] of a) if (b.get(file) !== stamp) return false;
  return true;
}

/** The stamp of a file that is not there (stampsNow(), stampsHold()). */
export const ABSENT = '-';

/** Per file in `files`, its stamp (fileStamp()), or ABSENT when it is gone. */
export function stampsNow(files: Iterable<string>): Map<string, string> {
  const stats = new Map<string, string | null>();
  const stamps = new Map<string, string>();
  for (const file of files) stamps.set(file, stampOf(file, stats) ?? ABSENT);
  return stamps;
}

/**
 * Whether each file in `stamps` has the stamp given there still
 * (fileStamp()): false once one is changed, gone, or there where its stamp
 * is ABSENT.
 */
export function stampsHold(stamps: ReadonlyMap<string, string>): boolean {
  const stats = new Map<string, string | null>();
  for (const [file, stamp] of stamps) {
    if ((stampOf(file, stats) ?? ABSENT) !== stamp) return false;
  }
  return true;
}

/** The stamp of `file`, from `stats` or read into it; null when gone. */
function stampOf(file: string, stats: Map<string, string | null>) {
  let stamp = stats.get(file);
  if (stamp === undefined) {
    try {
      stamp = fileStamp(file);
    } catch {
      // Removed since: left out.
      stamp = null;
    }
    stats.set(file, stamp);
  }
  return stamp;
}

/**
 * How long a manifest's import may take before importGraphic() gives up on
 * it, in milliseconds. One usually takes well under a second (tens of
 * milliseconds once warm); ten seconds leaves room for a slow import on a
 * loaded machine while the dev server's page, which waits on discovery,
 * still loads soon enough to be told why a graphic is missing.
 */
export const IMPORT_TIMEOUT = 10_000;

/**
 * The error importGraphic() throws for a manifest whose import failed, or
 * whose default export it refuses. `loaded`: each file the import had read
 * by then, normalized, with its stamp from just before it was read: the
 * one that failed may be among them (issue 1, item 145).
 */
export class ImportError extends Error {
  readonly loaded: ReadonlyMap<string, string>;
  constructor(
    message: string,
    loaded: ReadonlyMap<string, string>,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.loaded = loaded;
    // The import's own stack, which names the file that failed, where one
    // who logs `error.stack` looks; this one would name only this file.
    const { cause } = options ?? {};
    if (cause instanceof Error && cause.stack) this.stack = cause.stack;
  }
}

/**
 * The error importGraphic() throws for an import past IMPORT_TIMEOUT.
 * `loaded`: each file the import had read by then, as for ImportError:
 * where it hung is among them.
 */
export class ImportTimeoutError extends ImportError {}

/**
 * One stamp for every file under `dir`, at any depth: each file's path and
 * stamp (fileStamp()). It differs once a file under it is added,
 * removed or changed. `node_modules` and folders whose name starts with a
 * dot are skipped, as findGraphicDirs() skips them: a `graphics` option can
 * name the project's own folder. Throws when `dir` can't be read.
 */
export function folderStamp(dir: string): string {
  const lines: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      try {
        if (entry.isFile()) lines.push(`${path} ${fileStamp(path)}`);
        else if (
          entry.isDirectory() &&
          entry.name !== 'node_modules' &&
          !entry.name.startsWith('.')
        ) {
          walk(path);
        }
      } catch {
        // Removed while read: left out, so the stamp differs.
      }
    }
  };
  walk(dir);
  return lines.sort().join('\n');
}

/**
 * A graphic's `manifest.ts`, imported fresh. Throws when the directory is
 * not a graphic: a file missing, or a default export not from
 * `defineGraphic()`; and when the import has not finished after
 * IMPORT_TIMEOUT (a top-level `await` that never settles), though the
 * import goes on in the background. Vite's runnerImport() closes the
 * environment it imports in only once the import settles, and gives no way
 * to close it sooner, so an import that never settles keeps that
 * environment and the modules it loaded for as long as the process runs:
 * one more for each try (a restart of the dev server in the same process
 * does not free them).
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
  // Before the import, so an edit made while it runs differs from these.
  const seen = fileTimes(abs, []);
  // Each file the import reads, stamped just before it is read, so an edit
  // after the stamp differs from it: Vite's runner tells which modules an
  // import loaded only once it finishes, and a timed-out import reports
  // these (issue 1, item 141).
  const loaded = new Map<string, string>();
  const importing = runnerImport<{ default: GraphicDescriptor }>(manifest, {
    root,
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'taktful:loaded',
        enforce: 'pre',
        load(id) {
          const file = normalizePath(id.split('?')[0]!);
          if (!isAbsolute(file) || loaded.has(file)) return null;
          const stamp = stampOf(file, new Map());
          if (stamp !== null) loaded.set(file, stamp);
          return null;
        },
      },
    ],
  });
  // Not an unhandled rejection when it fails after the timeout.
  importing.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { module, dependencies } = await Promise.race([
    importing.catch((error: unknown) => {
      throw new ImportError(
        // Vite colours a syntax error's code frame for the terminal.
        stripVTControlCharacters(
          error instanceof Error ? error.message : String(error)
        ),
        new Map(loaded),
        { cause: error }
      );
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ImportTimeoutError(
              `taktful: the import of ${manifest} did not finish within ${IMPORT_TIMEOUT / 1000} s`,
              new Map(loaded)
            )
          ),
        IMPORT_TIMEOUT
      );
    }),
  ]).finally(() => clearTimeout(timer));
  const descriptor = module.default;
  if (
    typeof descriptor?.id !== 'string' ||
    !descriptor.id ||
    !descriptor.schema
  ) {
    throw new ImportError(
      `taktful: the default export of ${manifest} is not from defineGraphic()`,
      loaded
    );
  }
  // defineGraphic() refuses such an id; a descriptor written by hand gets
  // here with it.
  const problem = idProblem(descriptor.id);
  if (problem)
    throw new ImportError(`taktful: ${manifest}: ${problem}`, loaded);
  const imported = new Set(
    [manifest, ...dependencies].map((file) => normalizePath(resolve(file)))
  );
  // The files it imports outside its folder, known only now: their stamps
  // from before the import are not known, so each is checked again once.
  // A time read now can't tell whether the file changed while the import
  // ran, after it was read: file times need not follow this clock (a
  // network drive's). One in the folder and not in `seen` was made during
  // the import: left out, so it differs.
  for (const file of imported) {
    if (!seen.has(file) && dirname(file) !== abs) seen.set(file, UNKNOWN);
  }
  return {
    id: descriptor.id,
    name: outputName(descriptor.id),
    dir: abs,
    manifest,
    main,
    descriptor,
    dependencies: imported,
    loaded,
    seen,
  };
}

/** A folder that should hold a graphic and can't be listed. */
export interface LeftOut {
  /** The folder, absolute, with forward slashes. */
  dir: string;
  /** The folder as the project names it: src/news/score. */
  folder: string;
  /**
   * `import`: its manifest did not import, or a file of the graphic is
   * missing. `collision`: another graphic has its id or its output file.
   */
  kind: 'import' | 'collision';
  /** Why, for people. */
  why: string;
  error: Error;
  /** The import did not finish in time. */
  hung: boolean;
  /**
   * The import failed on a module that is not there. That file was never
   * read, so `outside` does not have it, and only trying again tells whether
   * it is there now.
   */
  missing: boolean;
  /** It has a manifest.ts and no graphic.ts yet. */
  waiting: boolean;
  /**
   * The stamp of the files under the folder as the import started
   * (folderStamp()), undefined when it could not be read.
   */
  stamp: string | undefined;
  /**
   * Each file outside the folder the import had read, with its stamp from
   * just before the read: the one it hung or failed in, or the one its id
   * comes from, may be among them (issue 1, items 142 and 145). Also,
   * stamped as the import started, those that the folder's earlier tries had
   * read and this one did not: a file removed, which the import then fails
   * on without reading it, is found again once it is back (ABSENT).
   */
  outside: ReadonlyMap<string, string>;
  /** The graphic, when its manifest imported (a collision). */
  entry?: GraphicEntry;
}

/** folderStamp(), or undefined when `dir` can't be read. */
function folderStampNow(dir: string): string | undefined {
  try {
    return folderStamp(dir);
  } catch {
    return undefined;
  }
}

/**
 * Whether a file under a folder left out, or one outside it that its import
 * had read, was added, removed or changed since that import started.
 */
export function changedSince(left: LeftOut): boolean {
  return folderStampNow(left.dir) !== left.stamp || !stampsHold(left.outside);
}

/**
 * Whether importGraphic() failed on a file or a package that is not there.
 * It is in none of the files the import read, so no edit to one mends it.
 */
export function isMissingModule(error: unknown): boolean {
  if (!(error instanceof ImportError)) return false;
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return code === 'ERR_LOAD_URL' || code === 'ERR_MODULE_NOT_FOUND';
}

/** Why `dir`, as given to importGraphic(), can't be listed, for people. */
function reason(root: string, dir: string, error: Error): string {
  const why = error.message.replace(/^taktful: /, '');
  // The folder is named beside the reason.
  if (why.startsWith(`${dir} has no `)) return why.slice(dir.length + 1);
  // A manifest that throws gives its own message, which may not say where:
  // the first of the files it imports that the stack names.
  if (!(error instanceof ImportError) || !(error.cause instanceof Error)) {
    return why;
  }
  const files = [...error.loaded.keys()];
  for (const line of error.cause.stack?.split('\n').slice(1) ?? []) {
    const file = files.find((f) => normalizePath(line).includes(`${f}:`));
    if (!file) continue;
    const name = normalizePath(relative(root, file));
    return why.includes(name) ? why : `${why} (in ${name})`;
  }
  return why;
}

/**
 * The graphics in `dirs`, relative to `root`, and the folders that can't be
 * listed: not a graphic, its manifest's import failed or did not finish (see
 * importGraphic()), or its graphic can't be beside one in `listed` or an
 * earlier one in `dirs` (checkBeside()). Both in the order of `dirs`. The
 * manifests are imported all at once, each in a Vite environment of its own
 * (runnerImport()), so n that hang take one timeout, not n. `before`: the
 * folders left out so far, by `dir`, for LeftOut.outside.
 */
export async function findGraphics(
  root: string,
  dirs: readonly string[],
  listed: readonly GraphicEntry[] = [],
  before: ReadonlyMap<string, LeftOut> = new Map()
): Promise<{ found: GraphicEntry[]; leftOut: LeftOut[] }> {
  const tries = await Promise.all(
    dirs.map(async (rel) => {
      const dir = normalizePath(resolve(root, rel));
      // Both before the import, so an edit made while it runs differs.
      const stamp = folderStampNow(dir);
      const earlier = stampsNow(before.get(dir)?.outside.keys() ?? []);
      const result = await importGraphic(root, rel).then(
        (entry) => ({ entry, error: undefined }),
        (error: Error) => ({ entry: undefined, error })
      );
      return { rel, dir, stamp, earlier, ...result };
    })
  );
  const found: GraphicEntry[] = [];
  const leftOut: LeftOut[] = [];
  for (const { rel, dir, stamp, earlier, entry, error } of tries) {
    let refused = error;
    if (entry) {
      try {
        checkBeside(root, [...listed, ...found], entry);
        found.push(entry);
        continue;
      } catch (collision) {
        refused = collision as Error;
      }
    }
    const failed = refused!;
    const loaded =
      entry?.loaded ?? (failed instanceof ImportError ? failed.loaded : []);
    leftOut.push({
      dir,
      folder: normalizePath(relative(root, dir)) || '.',
      kind: entry ? 'collision' : 'import',
      why: reason(root, rel, failed),
      error: failed,
      hung: failed instanceof ImportTimeoutError,
      missing: isMissingModule(failed),
      waiting:
        existsSync(resolve(dir, 'manifest.ts')) &&
        !existsSync(resolve(dir, 'graphic.ts')),
      stamp,
      outside: new Map(
        [...earlier, ...loaded].filter(([file]) => !file.startsWith(dir + '/'))
      ),
      entry,
    });
  }
  return { found, leftOut };
}

/**
 * The graphics in `dirs`, relative to `root`, their manifests imported.
 * Throws for a folder that is not a graphic (see importGraphic()), for two
 * graphics with one id, naming both folders, and for two whose ids give one
 * output file, naming both ids and folders: the first in `dirs`.
 */
export async function loadGraphics(
  root: string,
  dirs: string[]
): Promise<GraphicEntry[]> {
  const { found, leftOut } = await findGraphics(root, dirs);
  if (leftOut[0]) throw leftOut[0].error;
  return found;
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
