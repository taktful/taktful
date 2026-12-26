import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The last commit before outlines were matched. */
export const BASE = '339c79a';

/**
 * The tempo sources of `BASE`, from git, in a directory of their own that goes
 * when the process ends. The prototype runs on these, never on the code it is
 * compared with.
 */
const dir = mkdtempSync(join(tmpdir(), 'morph-base-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const tar = execFileSync('git', ['archive', BASE, 'src'], {
  cwd: fileURLToPath(new URL('../..', import.meta.url)),
  maxBuffer: 1 << 28,
});
execFileSync('tar', ['-x', '-C', dir], { input: tar });

// A captured end may have 2,000 segments in the prototype, so the cap becomes
// settable, and it reads the pairing by area.
const morph = join(dir, 'src/morph.ts');
const swap = (s: string, from: string, to: string): string => {
  if (s.split(from).length !== 2)
    throw new Error(`${BASE} has no one: ${from}`);
  return s.replace(from, to);
};
writeFileSync(
  morph,
  swap(
    swap(readFileSync(morph, 'utf8'), 'const CAP = 1000;', 'let CAP = 1000;'),
    'export const morphInternals = {',
    'export const morphInternals = { rankByArea, setCap: (n: number) => { CAP = n; },'
  )
);

/** A module of the base's `src`. */
export const load = (file: string) =>
  import(pathToFileURL(join(dir, 'src', file)).href);
