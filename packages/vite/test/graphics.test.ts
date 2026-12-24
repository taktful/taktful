import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findGraphicDirs } from '../src/graphic-dirs.ts';
import {
  changedSince,
  fileTimes,
  findGraphics,
  folderStamp,
  graphicDirOf,
  importGraphic,
  ImportError,
  loadGraphics,
  sameTimes,
} from '../src/graphics.ts';

let root: string;
/** A graphic in `dir` whose manifest gives `id`. */
const graphic = (dir: string, id: string) => {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(
    join(root, dir, 'manifest.ts'),
    `export default ${JSON.stringify({ id, name: id, schema: { type: 'object' } })};\n`
  );
  writeFileSync(join(root, dir, 'graphic.ts'), 'export default class {}\n');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'taktful-graphics-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// Issue 1, item 16: by the manifest's id, as discovery finds graphics.
describe('graphicDirOf()', () => {
  it("is the folder whose manifest has the id, not a folder named after it: src/a/score holds a-score, and score's folder is src/b/board", async () => {
    graphic('src/a/score', 'a-score');
    graphic('src/b/board', 'score');
    expect(await graphicDirOf('score', root)).toBe('src/b/board');
    expect(await graphicDirOf('a-score', root)).toBe('src/a/score');
  });

  it('is src/<id> when no graphic has the id, also with a folder of that name', async () => {
    graphic('src/news/lower-third', 'lower-third');
    expect(await graphicDirOf('com.example.tag', root)).toBe(
      'src/com.example.tag'
    );
    // A folder that is not a graphic does not count.
    mkdirSync(join(root, 'src/shared/tag'), { recursive: true });
    expect(await graphicDirOf('tag', root)).toBe('src/tag');
  });

  it('allows two folders with one name and different ids', async () => {
    graphic('src/news/score', 'news-score');
    graphic('src/sport/score', 'sport-score');
    expect(await graphicDirOf('sport-score', root)).toBe('src/sport/score');
  });

  it('refuses two graphics with one id, naming both folders, as the plugin does', async () => {
    graphic('src/news/score', 'score');
    graphic('src/sport/score', 'score');
    await expect(graphicDirOf('score', root)).rejects.toThrow(
      'taktful: two graphics with id "score": src/news/score and src/sport/score'
    );
  });
});

// Issue 1, item 15.
describe('loadGraphics()', () => {
  it('names both folders of two graphics with one id', async () => {
    graphic('src/news/ticker', 'ticker');
    graphic('src/sport/football/crawl', 'ticker');
    await expect(loadGraphics(root, findGraphicDirs(root))).rejects.toThrow(
      'taktful: two graphics with id "ticker": src/news/ticker and src/sport/football/crawl'
    );
    // Folders as the plugin's graphics option gives them.
    await expect(
      loadGraphics(root, ['./src/sport/football/crawl', 'src/news/ticker'])
    ).rejects.toThrow(
      'taktful: two graphics with id "ticker": src/sport/football/crawl and src/news/ticker'
    );
  });
});

// Issue 1, item 145: an import that fails gives the files it read, and the
// stack of what failed.
describe('importGraphic()', () => {
  it('an import that fails in a file outside the folder: the files it read, and the stack naming that file', async () => {
    graphic('src/x', 'x');
    mkdirSync(join(root, 'src/lib'));
    writeFileSync(
      join(root, 'src/lib/data.ts'),
      "throw new Error('data is broken');\nexport {};\n"
    );
    writeFileSync(
      join(root, 'src/x/manifest.ts'),
      "import '../lib/data.ts';\nexport default {};\n"
    );
    const error = await importGraphic(root, 'src/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImportError);
    const { message, stack, loaded } = error as ImportError;
    expect(message).toBe('data is broken');
    expect(stack).toContain('data.ts');
    expect([...loaded.keys()]).toContain(
      `${root.replaceAll('\\', '/')}/src/lib/data.ts`
    );
  });
});

describe('findGraphics()', () => {
  it('imports the others past a folder it cannot list, and keeps the order given', async () => {
    graphic('src/a', 'a');
    graphic('src/c', 'c');
    graphic('src/twin', 'a');
    mkdirSync(join(root, 'src/none'));
    const { found, leftOut } = await findGraphics(root, [
      'src/none',
      'src/c',
      'src/twin',
      'src/a',
    ]);
    expect(found.map((g) => g.id)).toEqual(['c', 'a']);
    expect(leftOut.map(({ folder, kind, why }) => [folder, kind, why])).toEqual(
      [
        ['src/none', 'import', 'has no manifest.ts'],
        ['src/a', 'collision', 'two graphics with id "a": src/twin and src/a'],
      ]
    );
    expect(leftOut[1]!.entry?.id).toBe('a');
  });

  it('leaves out one that clashes with a graphic listed already', async () => {
    graphic('src/a', 'a');
    graphic('src/twin', 'a');
    const { found: listed } = await findGraphics(root, ['src/twin']);
    const { found, leftOut } = await findGraphics(root, ['src/a'], listed);
    expect(found).toEqual([]);
    expect(leftOut.map(({ why }) => why)).toEqual([
      'two graphics with id "a": src/twin and src/a',
    ]);
  });

  it('a folder left out has changed once a file under it, or one outside it that it read, is another', async () => {
    graphic('src/a', 'a');
    graphic('src/twin', 'a');
    mkdirSync(join(root, 'src/ids'));
    const ids = join(root, 'src/ids/ids.ts');
    writeFileSync(ids, "export const id = 'a';\n");
    writeFileSync(
      join(root, 'src/twin/manifest.ts'),
      "import { id } from '../ids/ids.ts';\nexport default { id, schema: { type: 'object' } };\n"
    );
    const twin = async () =>
      (await findGraphics(root, ['src/a', 'src/twin'])).leftOut[0]!;
    let left = await twin();
    expect(left.kind).toBe('collision');
    expect(changedSince(left)).toBe(false);
    // Neither is a file a graphic is made of.
    for (const folder of ['node_modules', '.cache']) {
      mkdirSync(join(root, 'src/twin', folder));
      writeFileSync(join(root, 'src/twin', folder, 'x.ts'), '');
    }
    expect(changedSince(left)).toBe(false);
    // Its id comes from there.
    writeFileSync(ids, "export const id = 'b';\n");
    expect(changedSince(left)).toBe(true);
    writeFileSync(ids, "export const id = 'a';\n");
    left = await twin();
    mkdirSync(join(root, 'src/twin/lib'));
    writeFileSync(join(root, 'src/twin/lib/x.ts'), '');
    expect(changedSince(left)).toBe(true);
  });
});

// Issue 1, item 139: on a file system with coarse times, an edit within
// one time step that keeps the size keeps the modification time too.
describe('file stamps', () => {
  it('differ after an edit of equal size whose modification time is set back', () => {
    const dir = join(root, 'src/card');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'limits.ts');
    writeFileSync(file, 'export const minLength = 3;\n');
    // A whole second, as a file system with 2 s times keeps it.
    const at = new Date(Math.floor(Date.now() / 2000) * 2000);
    utimesSync(file, at, at);
    const times = fileTimes(dir, []);
    const stamp = folderStamp(dir);
    writeFileSync(file, 'export const minLength = 9;\n');
    utimesSync(file, at, at);
    expect(statSync(file).mtimeMs).toBe(at.getTime());
    expect(sameTimes(fileTimes(dir, []), times)).toBe(false);
    expect(folderStamp(dir)).not.toBe(stamp);
    // The same text again: the same stamps.
    writeFileSync(file, 'export const minLength = 3;\n');
    utimesSync(file, at, at);
    expect(sameTimes(fileTimes(dir, []), times)).toBe(true);
    expect(folderStamp(dir)).toBe(stamp);
  });
});
