import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findGraphicDirs, graphicDirOf } from '../src/graphic-dirs.ts';

let root: string;
/** A folder under the project, with a manifest.ts when `graphic`. */
const folder = (dir: string, graphic = true) => {
  mkdirSync(join(root, dir), { recursive: true });
  if (graphic) writeFileSync(join(root, dir, 'manifest.ts'), '');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'taktful-graphic-dirs-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('findGraphicDirs()', () => {
  it('finds a folder with a manifest.ts at any depth under src/, sorted', () => {
    folder('src/tag');
    folder('src/news/lower-third');
    folder('src/sport/football/score');
    folder('src/shared', false);
    expect(findGraphicDirs(root)).toEqual([
      'src/news/lower-third',
      'src/sport/football/score',
      'src/tag',
    ]);
  });

  it('does not look inside a graphic for more', () => {
    folder('src/card');
    folder('src/card/parts');
    expect(findGraphicDirs(root)).toEqual(['src/card']);
  });

  it('skips node_modules and folders whose name starts with a dot', () => {
    folder('src/node_modules/lib');
    folder('src/news/node_modules/lib');
    folder('src/.cache/old');
    folder('src/.hidden');
    folder('src/news/lower-third');
    expect(findGraphicDirs(root)).toEqual(['src/news/lower-third']);
  });

  it('takes no manifest.ts in src/ itself, and none outside it', () => {
    folder('src');
    folder('other/card');
    expect(findGraphicDirs(root)).toEqual([]);
  });

  it('finds nothing without src/', () => {
    expect(findGraphicDirs(root)).toEqual([]);
  });
});

describe('graphicDirOf()', () => {
  it('is the graphic folder named after the id, at any depth', () => {
    folder('src/news/lower-third');
    folder('src/tag');
    expect(graphicDirOf('lower-third', root)).toBe('src/news/lower-third');
    expect(graphicDirOf('tag', root)).toBe('src/tag');
  });

  it('is src/<id> when no graphic folder has the name', () => {
    folder('src/news/lower-third');
    expect(graphicDirOf('com.example.tag', root)).toBe('src/com.example.tag');
    // A folder that is not a graphic does not count.
    folder('src/shared/tag', false);
    expect(graphicDirOf('tag', root)).toBe('src/tag');
  });

  it('refuses a name two graphic folders have', () => {
    folder('src/news/score');
    folder('src/sport/score');
    expect(() => graphicDirOf('score', root)).toThrow(
      'more than one graphic folder is named "score": src/news/score, src/sport/score'
    );
  });
});
