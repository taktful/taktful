import { outputName } from './output-name.ts';

/**
 * Where the build writes a shared chunk: `chunks/<name>.<hash>.mjs`.
 *
 * A name and Rolldown's hash can both hold `-` and `_` (the hash is
 * base64url, of a length Rolldown picks), so `<name>-<hash>` cannot be
 * split back apart. A hash never holds a `.`, so the last `.` before
 * `.mjs` starts the hash, whatever the name holds (`lodash.debounce`).
 */
export const CHUNK_FILE_NAMES = 'chunks/[name].[hash].mjs';

/**
 * The file name pattern for a chunk named `name`: CHUNK_FILE_NAMES with the
 * name made safe as outputName() makes a graphic's id, keeping letters,
 * digits, `.`, `_` and `-`. An old npm package's name may hold `~`, `!`,
 * `'`, `(`, `)` and `*`, and a scoped one's chunk name holds a `+` (see
 * packageChunk()); each becomes `_`, so `@a/b(c)` is
 * `chunks/a_b_c_.<hash>.mjs`, and chunkName() reads back `a_b_c_`.
 *
 * Names that clean alike (`a(b`, `a*b`, `a_b` and `@a/b` are all `a_b`)
 * stay separate chunks, since Rolldown tells its groups apart by the name
 * before cleaning, and separate files: Rolldown gives each file its own
 * hash, even when the code is the same, and so too for names that differ
 * only in case.
 */
export function chunkFileName(name: string): string {
  return CHUNK_FILE_NAMES.replace('[name]', outputName(name));
}

/**
 * The name of the chunk a URL or path loads, as the build gave it
 * (`runtime`, `tempo`, `lit_reactive-element`), or undefined when it is not
 * a shared chunk's file.
 *
 *   chunkName('http://localhost:4421/chunks/runtime.Ab-_9x.mjs') // 'runtime'
 */
export function chunkName(url: string): string | undefined {
  return /(?:^|\/)chunks\/([^/]+)\.[^./]+\.mjs(?:[?#].*)?$/.exec(url)?.[1];
}
