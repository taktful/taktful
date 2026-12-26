import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import {
  build,
  createLogger,
  createServer,
  normalizePath,
  preview,
  type ViteDevServer,
} from 'vite';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { chunkName } from '../src/chunk-name.ts';
import {
  NOT_LISTED_EVENT,
  NOT_LISTED_PATH,
  PLACEHOLDER_MAX,
  PLACEHOLDER_PATH,
  PROBLEMS_EVENT,
  PROBLEMS_PATH,
  placeholderPath,
  type NotListed,
  type ProblemsEvent,
  type ProblemsSnapshot,
} from '../src/dev-paths.ts';
import { IMPORT_TIMEOUT } from '../src/graphics.ts';
import {
  coreExportModules,
  taktful,
  tempoAdapterExportModules,
} from '../src/index.ts';

/**
 * The plugin's imports of manifests in this test, in order: `start` as it
 * starts one; `limit` once IMPORT_TIMEOUT has passed since, just before it
 * gives up on one still running; and `second limit` once it has passed again
 * since that. So two imports overlap when both start before either's limit,
 * however slow the machine is, and what waits for them waits one timeout when
 * it is done before a second limit. It logs starts, not runs of the manifest:
 * an import past its limit goes on, and may run it only later.
 */
const importLog = vi.hoisted(
  (): { at: 'start' | 'limit' | 'second limit'; id: string }[] => []
);
/** The imports of `ids` started so far, in order. */
const importsStarted = (...ids: string[]) =>
  importLog
    .filter(({ at, id }) => at === 'start' && ids.includes(id))
    .map(({ id }) => id);
vi.mock('vite', async (importOriginal) => {
  const vite = await importOriginal<typeof import('vite')>();
  return {
    ...vite,
    runnerImport: ((id, config) => {
      importLog.push({ at: 'start', id });
      // Set before the plugin's own timer of the same length, so it runs
      // before it. The second is set then, not at the start, so a stall after
      // the imports start takes none of its time.
      setTimeout(() => {
        importLog.push({ at: 'limit', id });
        setTimeout(
          () => importLog.push({ at: 'second limit', id }),
          IMPORT_TIMEOUT
        ).unref();
      }, IMPORT_TIMEOUT).unref();
      return vite.runnerImport(id, config);
    }) as typeof vite.runnerImport,
  };
});

// Projects made in the package, so `@taktful/schema` resolves from its
// node_modules.
const packageDir = fileURLToPath(new URL('..', import.meta.url));

const manifest = (
  title: string
) => `import { defineGraphic, gdd } from '@taktful/schema';
import { minLength } from '../shared/limits.ts';

export default defineGraphic({
  id: 'card',
  name: 'Card',
  schema: gdd.object({
    title: gdd.singleLine({ default: ${JSON.stringify(title)}, minLength }),
  }),
});
`;

describe('taktful', () => {
  let root: string;
  let server: ViteDevServer | undefined;
  const write = (file: string, text: string) =>
    writeFileSync(join(root, 'src/card', file), text);

  beforeEach(() => {
    importLog.length = 0;
    root = mkdtempSync(join(packageDir, '.test-project-'));
    mkdirSync(join(root, 'src/card'), { recursive: true });
    mkdirSync(join(root, 'src/shared'));
    write('manifest.ts', manifest('Hello'));
    write('../shared/limits.ts', 'export const minLength = 3;\n');
    write('graphic.ts', 'export default class extends HTMLElement {}\n');
  });
  afterEach(async () => {
    await server?.close();
    server = undefined;
    rmSync(root, { recursive: true, force: true });
  });
  /**
   * A graphic two folders down, `src/news/lower-third`, with a thumbnail,
   * beside a folder of shared code that is not a graphic.
   */
  const nested = () => {
    const dir = join(root, 'src/news/lower-third');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'src/news/shared'));
    writeFileSync(
      join(root, 'src/news/shared/text.ts'),
      "export const title = 'News';\n"
    );
    writeFileSync(
      join(dir, 'manifest.ts'),
      `import { defineGraphic, gdd } from '@taktful/schema';
import { title } from '../shared/text.ts';
export default defineGraphic({
  id: 'lower-third',
  name: 'Lower third',
  schema: gdd.object({ title: gdd.singleLine({ default: title }) }),
});
`
    );
    writeFileSync(
      join(dir, 'graphic.ts'),
      'export default class extends HTMLElement {}\n'
    );
    copyFileSync(
      new URL('./fixtures/size.png', import.meta.url),
      join(dir, 'thumbnail.png')
    );
  };

  describe('in dev', () => {
    const start = async () => {
      server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        server: { port: 0, strictPort: false },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      await server.listen();
      const url = server.resolvedUrls!.local[0]!;
      return async () => {
        const response = await fetch(new URL(PROBLEMS_PATH.slice(1), url));
        return ((await response.json()) as ProblemsSnapshot).graphics['card']
          ?.problems;
      };
    };

    it('serves public/ under the graphic, and leaves malformed paths to Vite', async () => {
      mkdirSync(join(root, 'public/images'), { recursive: true });
      writeFileSync(join(root, 'public/images/logo.svg'), '<svg/>');
      writeFileSync(join(root, 'outside.svg'), '<svg/>');
      await start();
      const get = (path: string) =>
        fetch(new URL(path, server!.resolvedUrls!.local[0]!));

      const logo = await get('/src/card/images/logo.svg');
      expect(logo.status).toBe(200);
      expect(logo.headers.get('content-type')).toBe('image/svg+xml');
      expect(await logo.text()).toBe('<svg/>');
      // Not out of public/.
      expect((await get('/src/card/..%2F..%2Foutside.svg')).status).not.toBe(
        200
      );
      // A bad escape used to throw in the plugin, a 500 on any path.
      for (const path of ['/src/card/%E0', '/elsewhere/%E0']) {
        expect((await get(path)).status, path).not.toBe(500);
      }
    });

    it('finds, checks and lists a graphic in a nested folder, and serves public/ under it', async () => {
      nested();
      mkdirSync(join(root, 'public/images'), { recursive: true });
      writeFileSync(join(root, 'public/images/logo.svg'), '<svg/>');
      await start();
      const get = (path: string) =>
        fetch(new URL(path, server!.resolvedUrls!.local[0]!));
      const none = { problems: [], warnings: [] };
      expect(await (await get(PROBLEMS_PATH)).json()).toEqual({
        revision: expect.any(Number),
        graphics: { card: none, 'lower-third': none },
      });
      // The harness's list of graphics.
      const list = await (
        await get('/@id/__x00__virtual:taktful/graphics')
      ).text();
      expect(list).toContain('"lower-third"');
      expect(list).toContain('/src/news/lower-third/graphic.ts');
      const logo = await get('/src/news/lower-third/images/logo.svg');
      expect(logo.status).toBe(200);
      expect(await logo.text()).toBe('<svg/>');
    });

    it('lists the graphics for the harness by id, not by folder (issue 1, item 14)', async () => {
      for (const [dir, id] of [
        ['src/a/zeta', 'zeta'],
        ['src/b/alpha', 'alpha'],
        ['src/b/Beta', 'Beta'],
      ] as const) {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(
          join(root, dir, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: '${id}', name: '${id}', schema: gdd.object({}) });
`
        );
        writeFileSync(
          join(root, dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
      }
      await start();
      const list = await (
        await fetch(
          new URL(
            '/@id/__x00__virtual:taktful/graphics',
            server!.resolvedUrls!.local[0]!
          )
        )
      ).text();
      // By code unit: upper case first.
      expect([...list.matchAll(/id: "([^"]+)"/g)].map((m) => m[1])).toEqual([
        'Beta',
        'alpha',
        'card',
        'zeta',
      ]);
    });

    it("lists each graphic's name and folder for the harness, new after an edit of the name", async () => {
      nested();
      const problems = await start();
      const listed = async () => {
        const list = await (
          await fetch(
            new URL(
              '/@id/__x00__virtual:taktful/graphics',
              server!.resolvedUrls!.local[0]!
            )
          )
        ).text();
        // Its modules only as import()s, for the one shown.
        expect(list).not.toMatch(/^import .*manifest/m);
        return [
          ...list.matchAll(
            /id: "([^"]+)",\s+name: "([^"]+)",\s+folder: "([^"]+)"/g
          ),
        ].map((m) => m.slice(1));
      };
      expect(await listed()).toEqual([
        ['card', 'Card', 'src/card'],
        ['lower-third', 'Lower third', 'src/news/lower-third'],
      ]);

      const reported: unknown[] = [];
      const send = server!.ws.send.bind(server!.ws);
      server!.ws.send = ((...args: Parameters<typeof send>) => {
        if (args[0] === PROBLEMS_EVENT) reported.push(args[1]);
        return send(...args);
      }) as typeof send;
      write(
        'manifest.ts',
        manifest('Hello').replace("name: 'Card'", "name: 'Score card'")
      );
      expect(await problems()).toEqual([]);
      expect(reported).toContainEqual({
        revision: expect.any(Number),
        id: 'card',
        name: 'Score card',
        problems: [],
        warnings: [],
      });
      expect((await listed())[0]).toEqual(['card', 'Score card', 'src/card']);
    });

    it('starts with a graphic the build would refuse, and says why', async () => {
      write('manifest.ts', manifest('x'));
      const problems = await start();
      expect(await problems()).toEqual([
        expect.stringMatching(/^the defaults do not match the schema: title/),
      ]);
    });

    it('checks again after an edit to the manifest, a file it imports, or a thumbnail', async () => {
      const problems = await start();
      expect(await problems()).toEqual([]);

      write('manifest.ts', manifest('x'));
      await expect
        .poll(problems)
        .toEqual([expect.stringMatching(/^the defaults do not match/)]);

      // A file the manifest imports, outside its directory.
      write('../shared/limits.ts', 'export const minLength = 1;\n');
      await expect.poll(problems).toEqual([]);

      // A thumbnail next to it.
      copyFileSync(
        new URL('./fixtures/size.jpg', import.meta.url),
        join(root, 'src/card/thumbnail.png')
      );
      await expect
        .poll(problems)
        .toEqual(['thumbnail.png: a JPEG image named .png']);
      rmSync(join(root, 'src/card/thumbnail.png'));
      await expect.poll(problems).toEqual([]);

      // A manifest that no longer imports keeps the server running.
      write('manifest.ts', 'export default {};\n');
      await expect
        .poll(problems)
        .toEqual([expect.stringMatching(/is not from defineGraphic\(\)$/)]);
      write('manifest.ts', manifest('Hello'));
      await expect.poll(problems).toEqual([]);
    });

    describe('a listed graphic whose manifest imports a file that is not there', () => {
      const importing = (file: string) =>
        `import ${JSON.stringify(file)};\n${manifest('Hello')}`;

      it.each([
        ['outside its folder', '../shared/later/data.ts'],
        // Only files right in the folder are its own.
        ['in a folder in it', './lib/data.ts'],
      ])('is checked again once it is added %s', async (_, file) => {
        const problems = await start();
        mkdirSync(join(root, 'src/card', file, '..'), { recursive: true });
        // Vite's watcher reports nothing written in the first milliseconds
        // after listen(), before it watches src/.
        await new Promise((r) => setTimeout(r, 1000));
        write('manifest.ts', importing(file));
        // By the events alone: asking for the problems would check it again.
        const told: string[][] = [];
        const send = server!.ws.send.bind(server!.ws);
        server!.ws.send = ((...args: Parameters<typeof send>) => {
          if (args[0] === PROBLEMS_EVENT) {
            told.push((args[1] as ProblemsEvent).problems);
          }
          return send(...args);
        }) as typeof send;
        await expect
          .poll(() => told.at(-1))
          .toEqual([expect.stringContaining(file)]);
        write(file, 'export {};\n');
        await expect.poll(() => told.at(-1)).toEqual([]);
        expect(await problems()).toEqual([]);
      });

      it('is checked again as the page loads, where the watcher saw nothing', async () => {
        const problems = await start();
        const emit = server!.watcher.emit.bind(server!.watcher);
        server!.watcher.emit = ((event: string, ...args: unknown[]) =>
          args.some((a) => typeof a === 'string' && a.includes('/src/'))
            ? false
            : emit(event, ...args)) as typeof emit;
        write('manifest.ts', importing('../shared/later.ts'));
        const failed = [expect.stringContaining('../shared/later.ts')];
        expect(await problems()).toEqual(failed);
        expect(await problems()).toEqual(failed);
        write('../shared/later.ts', 'export {};\n');
        expect(await problems()).toEqual([]);
      });
    });

    it('lists a graphic added while it runs, and drops one removed (issue 1, item 110)', async () => {
      const problems = await start();
      const url = server!.resolvedUrls!.local[0]!;
      const ids = async () =>
        [
          ...(
            await (
              await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
            ).text()
          ).matchAll(/id: "([^"]+)"/g),
        ].map((m) => m[1]);
      const checked = async () =>
        Object.keys(
          (
            (await (
              await fetch(new URL(PROBLEMS_PATH.slice(1), url))
            ).json()) as ProblemsSnapshot
          ).graphics
        ).sort();
      const reloads: unknown[] = [];
      const send = server!.ws.send.bind(server!.ws);
      server!.ws.send = ((...args: Parameters<typeof send>) => {
        if ((args[0] as { type?: string }).type === 'full-reload') {
          reloads.push(args[0]);
        }
        return send(...args);
      }) as typeof send;
      expect(await ids()).toEqual(['card']);
      expect(await problems()).toEqual([]);

      // The manifest first, the module after it, as an editor saves them.
      const dir = join(root, 'src/news/new');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'new', name: 'New', schema: gdd.object({}) });
`
      );
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      await expect.poll(ids).toEqual(['card', 'new']);
      await expect.poll(checked).toEqual(['card', 'new']);
      expect(reloads.length).toBeGreaterThan(0);

      reloads.length = 0;
      rmSync(join(root, 'src/news'), { recursive: true });
      await expect.poll(ids).toEqual(['card']);
      await expect.poll(checked).toEqual(['card']);
      expect(reloads.length).toBeGreaterThan(0);
      // The graphic left is checked as before.
      write('manifest.ts', manifest('x'));
      await expect
        .poll(problems)
        .toEqual([expect.stringMatching(/^the defaults do not match/)]);
    });

    it('lists a graphic folder the watcher saw no event for once the harness loads (issue 1, item 121)', async ({
      annotate,
    }) => {
      // A folder made elsewhere, copied in at once, as cp -r does.
      const made = mkdtempSync(join(packageDir, '.test-made-'));
      try {
        mkdirSync(join(made, 'new/lib'), { recursive: true });
        writeFileSync(
          join(made, 'new/lib/name.ts'),
          "export const name = 'New';\n"
        );
        writeFileSync(
          join(made, 'new/manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
import { name } from './lib/name.ts';
export default defineGraphic({ id: 'new', name, schema: gdd.object({}) });
`
        );
        writeFileSync(
          join(made, 'new/graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        const events: string[] = [];
        server!.watcher.on('all', (event: string, f: string) => {
          if (f.includes('/src/new')) events.push(event);
        });
        // Right after listen(), before Vite's watcher watches src/, which
        // then reports nothing for it.
        cpSync(join(made, 'new'), join(root, 'src/new'), { recursive: true });
        const ids = async () =>
          [
            ...(
              await (
                await fetch(
                  new URL('/@id/__x00__virtual:taktful/graphics', url)
                )
              ).text()
            ).matchAll(/id: "([^"]+)"/g),
          ].map((m) => m[1]);
        await new Promise((r) => setTimeout(r, 2000));
        // The page lists the graphic either way; the copy was missed only if
        // the watcher reported nothing for it.
        await annotate(
          events.length === 0
            ? 'the watcher reported nothing for the copy'
            : `the watcher reported the copy (${events.length} events)`
        );
        // The harness's page finds the folder before it is served.
        expect((await fetch(url)).status).toBe(200);
        expect(await ids()).toEqual(['card', 'new']);
        rmSync(join(root, 'src/new'), { recursive: true });
        await fetch(url);
        await expect.poll(ids).toEqual(['card']);
      } finally {
        rmSync(made, { recursive: true, force: true });
      }
    });

    it('checks a graphic edited without a watcher event when asked for the problems (issue 1, item 123)', async () => {
      // A file the manifest imports, which counts its imports.
      const imports = join(root, 'imports.txt');
      writeFileSync(imports, '');
      const limits = (minLength: number) =>
        `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(imports)}, 'x');
export const minLength = ${minLength};
`;
      write('../shared/limits.ts', limits(3));
      const problems = await start();
      const url = server!.resolvedUrls!.local[0]!;
      // As in the first milliseconds after listen(), before Vite's watcher
      // watches src/: it reports nothing written there.
      const emit = server!.watcher.emit.bind(server!.watcher);
      server!.watcher.emit = ((event: string, ...args: unknown[]) =>
        args.some((a) => typeof a === 'string' && a.includes('/src/'))
          ? false
          : emit(event, ...args)) as typeof emit;
      expect(await problems()).toEqual([]);

      // The manifest: the problems, which the harness asks for on every
      // load, check it again.
      write('manifest.ts', manifest('x'));
      expect(await problems()).toEqual([
        expect.stringMatching(/^the defaults do not match/),
      ]);
      // A thumbnail added, then removed: the problems check again.
      copyFileSync(
        new URL('./fixtures/size.jpg', import.meta.url),
        join(root, 'src/card/thumbnail.png')
      );
      expect(await problems()).toEqual([
        expect.stringMatching(/^the defaults do not match/),
        'thumbnail.png: a JPEG image named .png',
      ]);
      rmSync(join(root, 'src/card/thumbnail.png'));
      expect(await problems()).toEqual([
        expect.stringMatching(/^the defaults do not match/),
      ]);
      // A file it imports, outside its folder.
      write('../shared/limits.ts', limits(1));
      expect(await problems()).toEqual([]);

      // Nothing edited since: no check.
      const checked = readFileSync(imports, 'utf8').length;
      await fetch(url);
      expect(await problems()).toEqual([]);
      expect(readFileSync(imports, 'utf8').length).toBe(checked);
    });

    it('checks a graphic whose import was edited within one file time step, keeping its size, when asked for the problems (issue 1, item 139)', async () => {
      const limits = join(root, 'src/shared/limits.ts');
      // A whole second, as a file system with 2 s times keeps it.
      const at = new Date(Math.floor(Date.now() / 2000) * 2000);
      utimesSync(limits, at, at);
      const problems = await start();
      // No watcher event for src/, as in the first milliseconds after
      // listen(): only the stamps tell.
      const emit = server!.watcher.emit.bind(server!.watcher);
      server!.watcher.emit = ((event: string, ...args: unknown[]) =>
        args.some((a) => typeof a === 'string' && a.includes('/src/'))
          ? false
          : emit(event, ...args)) as typeof emit;
      expect(await problems()).toEqual([]);
      // As long, with the same time: "Hello" is now too short.
      write('../shared/limits.ts', 'export const minLength = 9;\n');
      utimesSync(limits, at, at);
      expect(await problems()).toEqual([
        expect.stringMatching(/^the defaults do not match/),
      ]);
    });

    for (const [what, behind] of [
      ['', 0],
      [', with file times 10 s behind the clock (a network drive)', 10_000],
    ] as const) {
      it(`checks again a file the manifest imports that changed while the first import ran${what} (issue 1, item 123)`, async () => {
        // The manifest says when it has been read, then waits for `gate`;
        // the file it imports, which counts its imports, is read by then.
        const imported = join(root, 'imported');
        const gate = join(root, 'continue');
        const imports = join(root, 'imports.txt');
        writeFileSync(imports, '');
        const limits = (minLength: number) => {
          write(
            '../shared/limits.ts',
            `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(imports)}, 'x');
export const minLength = ${minLength};
`
          );
          const at = new Date(Date.now() - behind);
          utimesSync(join(root, 'src/shared/limits.ts'), at, at);
        };
        limits(3);
        write(
          'manifest.ts',
          `import { writeFileSync, existsSync } from 'node:fs';
${manifest('x')}
writeFileSync(${JSON.stringify(imported)}, '');
while (!existsSync(${JSON.stringify(gate)})) {
  await new Promise((r) => setTimeout(r, 5));
}
`
        );
        const starting = createServer({
          root,
          configFile: false,
          logLevel: 'silent',
          plugins: [taktful()],
          server: { port: 0, strictPort: false },
          optimizeDeps: { noDiscovery: true, include: [] },
        });
        while (!existsSync(imported)) {
          await new Promise((r) => setTimeout(r, 5));
        }
        // Before the dev server watches anything: no event for it, ever.
        limits(1);
        writeFileSync(gate, '');
        server = await starting;
        await server.listen();
        const url = server.resolvedUrls!.local[0]!;
        const problems = async () =>
          (
            (await (
              await fetch(new URL(PROBLEMS_PATH.slice(1), url))
            ).json()) as ProblemsSnapshot
          ).graphics['card']?.problems;
        expect(await problems()).toEqual([]);
        // Checked again once, then settled.
        const checked = readFileSync(imports, 'utf8').length;
        expect(await problems()).toEqual([]);
        expect(await problems()).toEqual([]);
        expect(readFileSync(imports, 'utf8').length).toBe(checked);
      });
    }

    it('checks again a file the manifest imports that changed while a later check ran (issue 1, item 123)', async () => {
      const problems = await start();
      // As in the first milliseconds after listen(): the watcher reports
      // nothing written under src/.
      const emit = server!.watcher.emit.bind(server!.watcher);
      server!.watcher.emit = ((event: string, ...args: unknown[]) =>
        args.some((a) => typeof a === 'string' && a.includes('/src/'))
          ? false
          : emit(event, ...args)) as typeof emit;
      const reported: unknown[] = [];
      const send = server!.ws.send.bind(server!.ws);
      server!.ws.send = ((...args: Parameters<typeof send>) => {
        if (args[0] === PROBLEMS_EVENT) reported.push(args[1]);
        return send(...args);
      }) as typeof send;
      const imported = join(root, 'imported');
      const gate = join(root, 'continue');
      write(
        'manifest.ts',
        `import { writeFileSync, existsSync } from 'node:fs';
${manifest('xy')}
writeFileSync(${JSON.stringify(imported)}, '');
while (!existsSync(${JSON.stringify(gate)})) {
  await new Promise((r) => setTimeout(r, 5));
}
`
      );
      // The problems start the check, and wait for it: not awaited yet.
      const first = problems();
      while (!existsSync(imported)) await new Promise((r) => setTimeout(r, 5));
      write('../shared/limits.ts', 'export const minLength = 1;\n');
      writeFileSync(gate, '');
      // The check read minLength 3: "xy" is too short.
      expect(await first).toEqual([
        expect.stringMatching(/^the defaults do not match/),
      ]);
      expect(reported.length).toBeGreaterThan(0);
      // The file it imports changed after it was read: checked again.
      expect(await problems()).toEqual([]);
    });

    it('gives up on a manifest whose import never finishes, and says so (issue 1, item 125)', async () => {
      const problems = await start();
      const url = server!.resolvedUrls!.local[0]!;
      const warnings: string[] = [];
      const warn = server!.config.logger.warn;
      server!.config.logger.warn = (message, options) => {
        warnings.push(stripVTControlCharacters(message));
        warn(message, options);
      };
      // Vite's watcher reports nothing written in the first milliseconds
      // after listen(), before it watches src/: write after that.
      await new Promise((r) => setTimeout(r, 1000));
      const hang = 'await new Promise(() => {});\nexport default {};\n';
      // A new graphic, and the one there edited.
      const dir = join(root, 'src/hang');
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      writeFileSync(join(dir, 'manifest.ts'), hang);
      write('manifest.ts', hang);

      const page = await fetch(url);
      expect(page.status).toBe(200);
      // The files' events can queue a second discovery pass, which doesn't
      // import the hung folder again (item 127). The page came before a
      // second limit: it waited one timeout.
      const hung = normalizePath(join(dir, 'manifest.ts'));
      expect(importLog.filter(({ id }) => id === hung)).toEqual([
        { at: 'start', id: hung },
        { at: 'limit', id: hung },
      ]);
      expect(
        await (
          await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
        ).text()
      ).not.toContain('"hang"');
      const imported = (folder: string) =>
        `the import of ${normalizePath(root)}/src/${folder}/manifest.ts did not finish within 10 s`;
      expect(warnings.join('\n')).toContain(`not listed: ${imported('hang')}`);
      await expect.poll(problems).toEqual([imported('card')]);
      expect(warnings.join('\n')).toContain(
        `"card" would not build:\n  - ${imported('card')}`
      );
    });

    describe('hung manifests (issue 1, item 127)', () => {
      const hang = 'await new Promise(() => {});\nexport default {};\n';
      /** A new graphic in src/`folder` whose manifest's import never ends. */
      const hungGraphic = (folder: string) => {
        const dir = join(root, 'src', folder);
        mkdirSync(dir);
        writeFileSync(
          join(dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        writeFileSync(join(dir, 'manifest.ts'), hang);
        return dir;
      };
      /** Loads the harness's page. */
      const loadPage = async (url: string) => {
        const page = await fetch(url);
        expect(page.status).toBe(200);
        await page.text();
      };
      /** Once no check or look for graphics is running or queued. */
      const settled = async (url: string) => {
        await (await fetch(new URL(NOT_LISTED_PATH.slice(1), url))).text();
      };
      /** The manifest in src/`folder`, as importLog has it. */
      const manifestIn = (folder: string) =>
        normalizePath(join(root, 'src', folder, 'manifest.ts'));
      /** Once the watcher has reported `file` added. */
      const added = (file: string) =>
        new Promise<void>((resolve) => {
          const on = (f: string) => {
            if (normalizePath(f) !== normalizePath(file)) return;
            server!.watcher.off('add', on);
            resolve();
          };
          server!.watcher.on('add', on);
        });
      const listed = async (url: string) =>
        (
          await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
        ).text();

      it('a hung manifest and a burst of file events: the page answers within about one timeout, and the folder is imported again once a file under it changes', async () => {
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        // Vite's watcher reports nothing written in the first milliseconds
        // after listen(), before it watches src/: write after that.
        await new Promise((r) => setTimeout(r, 1000));
        const last = added(join(root, 'src/hang/c.ts'));
        const dir = hungGraphic('hang');
        // A burst: more events while the first pass imports, which queue a
        // second pass before the page asks.
        for (const name of ['a', 'b', 'c']) {
          writeFileSync(join(dir, `${name}.ts`), `export const ${name} = 1;\n`);
        }
        await last;
        await loadPage(url);
        expect(await listed(url)).not.toContain('"hang"');
        // One import: the second pass didn't import it again. The page came
        // before a second limit: it waited one timeout.
        await settled(url);
        const hung = manifestIn('hang');
        expect(importLog.filter(({ id }) => id === hung)).toEqual([
          { at: 'start', id: hung },
          { at: 'limit', id: hung },
        ]);

        // Mended: imported again, and listed.
        writeFileSync(
          join(dir, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'hang', name: 'Hang', schema: gdd.object({}) });
`
        );
        await expect.poll(() => listed(url)).toContain('"hang"');
      });

      it('two hung manifests: the page answers within about one timeout, not two', async () => {
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        await new Promise((r) => setTimeout(r, 1000));
        const last = added(join(root, 'src/hang-two/manifest.ts'));
        hungGraphic('hang-one');
        hungGraphic('hang-two');
        await last;
        await loadPage(url);
        // Both started before either's limit, and neither again after it.
        // The page came before a second limit: it waited one timeout.
        await settled(url);
        const one = manifestIn('hang-one');
        const two = manifestIn('hang-two');
        expect(importLog.filter(({ id }) => id === one || id === two)).toEqual([
          { at: 'start', id: one },
          { at: 'start', id: two },
          { at: 'limit', id: one },
          { at: 'limit', id: two },
        ]);
        const list = await listed(url);
        expect(list).not.toContain('"hang-one"');
        expect(list).not.toContain('"hang-two"');
      });

      it('a burst of edits to a listed graphic while its check imports makes one check more, not one each (issue 1, item 131)', async () => {
        const problems = await start();
        await new Promise((r) => setTimeout(r, 1000));
        // The manifest counts its imports, says it has been read, and waits
        // for `gate`.
        const imports = join(root, 'imports.txt');
        const imported = join(root, 'imported');
        const gate = join(root, 'continue');
        writeFileSync(imports, '');
        const file = join(root, 'src/card/manifest.ts');
        write(
          'manifest.ts',
          `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
${manifest('Hello')}
appendFileSync(${JSON.stringify(imports)}, 'x');
writeFileSync(${JSON.stringify(imported)}, '');
while (!existsSync(${JSON.stringify(gate)})) {
  await new Promise((r) => setTimeout(r, 5));
}
`
        );
        while (!existsSync(imported)) {
          await new Promise((r) => setTimeout(r, 5));
        }
        for (let i = 0; i < 5; i++) {
          server!.watcher.emit('change', file);
          await new Promise((r) => setTimeout(r, 20));
        }
        writeFileSync(gate, '');
        expect(await problems()).toEqual([]);
        // The one running, and one after it for the five events.
        expect(readFileSync(imports, 'utf8')).toBe('xx');
      });

      it("a burst of edits to a listed graphic's hung manifest: one import, and the problems answer within about one timeout (issue 1, item 131)", async () => {
        const problems = await start();
        await new Promise((r) => setTimeout(r, 1000));
        const file = manifestIn('card');
        write('manifest.ts', hang);
        // A save the watcher reports as several events, the later ones
        // while the first check imports.
        for (let i = 0; i < 3; i++) {
          server!.watcher.emit('change', file);
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(await problems()).toEqual([
          `the import of ${normalizePath(root)}/src/card/manifest.ts did not finish within 10 s`,
        ]);
        // One import at start and one for the edits, not one per event, so
        // the problems waited one timeout.
        expect(importsStarted(file)).toEqual([file, file]);

        // Mended: checked again.
        write('manifest.ts', manifest('Hello'));
        await expect.poll(problems).toEqual([]);
      });

      it('a listed graphic whose check hangs in a file its manifest imports for the first time is checked again once that file changes (issue 1, item 141)', async () => {
        const problems = await start();
        await new Promise((r) => setTimeout(r, 1000));
        mkdirSync(join(root, 'src/lib'));
        const data = join(root, 'src/lib/data.ts');
        writeFileSync(data, hang);
        write('manifest.ts', `import '../lib/data.ts';\n${manifest('Hello')}`);
        const timedOut = [
          `the import of ${normalizePath(root)}/src/card/manifest.ts did not finish within 10 s`,
        ];
        expect(await problems()).toEqual(timedOut);
        // Nothing changed since: a page load doesn't import it again after
        // the import at start and the one for the edit.
        expect(await problems()).toEqual(timedOut);
        const card = manifestIn('card');
        expect(importsStarted(card)).toEqual([card, card]);
        // Mended where it hung: checked again, from the watcher's event or
        // the page's load.
        writeFileSync(data, 'export {};\n');
        await expect.poll(problems).toEqual([]);
      });

      it("the event of a listed graphic's manifest, late, while its import hangs in a file it reads for the first time, doesn't run the import again", async () => {
        const problems = await start();
        await new Promise((r) => setTimeout(r, 1000));
        const imports = join(root, 'imports.txt');
        writeFileSync(imports, '');
        mkdirSync(join(root, 'src/lib'));
        const data = join(root, 'src/lib/data.ts');
        writeFileSync(
          data,
          `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(imports)}, 'x');
${hang}`
        );
        write('manifest.ts', `import '../lib/data.ts';\n${manifest('Hello')}`);
        const timedOut = [
          `the import of ${normalizePath(root)}/src/card/manifest.ts did not finish within 10 s`,
        ];
        // The problems start the check, and wait for it: not awaited yet.
        const first = problems();
        while (!readFileSync(imports, 'utf8')) {
          await new Promise((r) => setTimeout(r, 5));
        }
        // Queues a check that doesn't know of data.ts yet.
        server!.watcher.emit('change', join(root, 'src/card/manifest.ts'));
        expect(await first).toEqual(timedOut);
        // Waits for the check queued.
        expect(await problems()).toEqual(timedOut);
        expect(readFileSync(imports, 'utf8')).toBe('x');
        // Mended where it hung: checked again.
        writeFileSync(data, 'export {};\n');
        await expect.poll(problems).toEqual([]);
      });

      it('a new graphic folder whose manifest hangs in a file outside the folder is imported again once that file changes (issue 1, item 142)', async () => {
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        await new Promise((r) => setTimeout(r, 1000));
        mkdirSync(join(root, 'src/lib'));
        const data = join(root, 'src/lib/data.ts');
        writeFileSync(data, hang);
        const last = added(join(root, 'src/x/manifest.ts'));
        const dir = join(root, 'src/x');
        mkdirSync(dir);
        writeFileSync(
          join(dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        writeFileSync(
          join(dir, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
import '../lib/data.ts';
export default defineGraphic({ id: 'x', name: 'X', schema: gdd.object({}) });
`
        );
        await last;
        await loadPage(url);
        expect(await listed(url)).not.toContain('"x"');
        // Nothing changed since: a page load doesn't import it again.
        await loadPage(url);
        await settled(url);
        expect(importsStarted(manifestIn('x'))).toEqual([manifestIn('x')]);
        // Mended where it hung: imported again, from the watcher's event or
        // the page's load, and listed.
        writeFileSync(data, 'export {};\n');
        await expect
          .poll(async () => {
            await loadPage(url);
            return listed(url);
          })
          .toContain('"x"');
      });

      describe('files outside the project a hung folder had read (issue 1, item 142)', () => {
        let outside: string;
        beforeEach(() => {
          // Outside the project, in the workspace, where Vite's fs.allow
          // lets the page load it.
          outside = mkdtempSync(join(packageDir, '.test-project-outside-'));
        });
        afterEach(() => {
          rmSync(outside, { recursive: true, force: true });
        });
        /** The files watched in `outside`. */
        const watched = () => server!.watcher.getWatched()[outside] ?? [];
        /**
         * src/`folder` with a manifest that imports each of `files`, and
         * hangs itself when `hangs`.
         */
        const folder = (folder: string, files: string[], hangs: boolean) => {
          const dir = join(root, 'src', folder);
          mkdirSync(dir, { recursive: true });
          writeFileSync(
            join(dir, 'graphic.ts'),
            'export default class extends HTMLElement {}\n'
          );
          writeFileSync(
            join(dir, 'manifest.ts'),
            `import { defineGraphic, gdd } from '@taktful/schema';
${files.map((f) => `import ${JSON.stringify(f)};`).join('\n')}
${hangs ? 'await new Promise(() => {});' : ''}
export default defineGraphic({ id: '${folder}', name: 'X', schema: gdd.object({}) });
`
          );
          return dir;
        };
        /** Whether writing `text` to `file` brings a change event within 30 s. */
        const changeSeen = (file: string, text: string) =>
          new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => done(false), 30_000);
            const on = (f: string) => {
              if (normalizePath(f) === normalizePath(file)) done(true);
            };
            const done = (seen: boolean) => {
              clearTimeout(timer);
              server!.watcher.off('change', on);
              resolve(seen);
            };
            server!.watcher.on('change', on);
            writeFileSync(file, text);
          });
        const sorted = () => [...watched()].sort();
        const fs = (file: string) => `/@fs${normalizePath(file)}`;

        it('stay watched where the page loaded them, before the folder hung or after', async () => {
          const before = join(outside, 'before.ts');
          const after = join(outside, 'after.ts');
          writeFileSync(before, 'export const v = 1;\n');
          writeFileSync(after, 'export const v = 1;\n');
          await start();
          const url = server!.resolvedUrls!.local[0]!;
          await new Promise((r) => setTimeout(r, 1000));
          // Vite watches each file outside the project the page loads. The
          // watcher has a file only once it has read its stats, after this.
          await server!.transformRequest(fs(before));
          await expect.poll(watched).toEqual(['before.ts']);
          const dir = folder('x', [before, after], true);
          await loadPage(url);
          expect(await listed(url)).not.toContain('"x"');
          await expect.poll(sorted).toEqual(['after.ts', 'before.ts']);
          await server!.transformRequest(fs(after));
          rmSync(dir, { recursive: true });
          await loadPage(url);
          expect(sorted()).toEqual(['after.ts', 'before.ts']);
          // Edits still reach the page: Vite drops the cached code after the
          // change event.
          for (const file of [before, after]) {
            expect(await changeSeen(file, 'export const v = 2;\n')).toBe(true);
            await expect
              .poll(
                async () => (await server!.transformRequest(fs(file)))?.code
              )
              .toContain('v = 2');
          }
        });

        it('stay watched where a listed graphic imports them, the hung folder once listed among them', async () => {
          const shared = join(outside, 'shared.ts');
          const mine = join(outside, 'mine.ts');
          writeFileSync(shared, 'export {};\n');
          writeFileSync(mine, 'export {};\n');
          write(
            'manifest.ts',
            `import ${JSON.stringify(shared)};\n${manifest('Hello')}`
          );
          const problems = await start();
          expect(await problems()).toEqual([]);
          const url = server!.resolvedUrls!.local[0]!;
          await new Promise((r) => setTimeout(r, 1000));
          folder('x', [shared, mine], true);
          await loadPage(url);
          expect(await listed(url)).not.toContain('"x"');
          await expect.poll(sorted).toEqual(['mine.ts', 'shared.ts']);
          // Mended, importing mine.ts alone: listed.
          folder('x', [mine], false);
          await expect
            .poll(async () => {
              await loadPage(url);
              return listed(url);
            })
            .toContain('"x"');
          expect(sorted()).toEqual(['mine.ts', 'shared.ts']);
          expect(await changeSeen(shared, 'export const s = 2;\n')).toBe(true);
          expect(await changeSeen(mine, 'export const m = 2;\n')).toBe(true);
        });

        it('bring the folder back on a watcher event alone, once mended', async () => {
          // No page load after the edit: the watcher event for a file
          // outside src/ that the hung import read is what finds it again
          // (mayFind()).
          const data = join(outside, 'data.ts');
          writeFileSync(data, hang);
          await start();
          const url = server!.resolvedUrls!.local[0]!;
          await new Promise((r) => setTimeout(r, 1000));
          folder('x', [data], false);
          await loadPage(url);
          expect(await listed(url)).not.toContain('"x"');
          await expect.poll(watched).toEqual(['data.ts']);
          writeFileSync(data, 'export {};\n');
          await expect.poll(() => listed(url)).toContain('"x"');
        });
      });

      describe('imports that fail in a file outside the folder (issue 1, item 145)', () => {
        const fails = "throw new Error('data is broken');\nexport {};\n";
        /** src/x with a manifest that imports src/lib/data.ts. */
        const importsData = () => {
          const dir = join(root, 'src/x');
          mkdirSync(dir);
          writeFileSync(
            join(dir, 'graphic.ts'),
            'export default class extends HTMLElement {}\n'
          );
          writeFileSync(
            join(dir, 'manifest.ts'),
            `import { defineGraphic, gdd } from '@taktful/schema';
import '../lib/data.ts';
export default defineGraphic({ id: 'x', name: 'X', schema: gdd.object({}) });
`
          );
        };
        /** The "not listed" warnings logged from now on. */
        const notListed = () => {
          const warnings: string[] = [];
          const warn = server!.config.logger.warn;
          server!.config.logger.warn = (message, options) => {
            const text = stripVTControlCharacters(message);
            if (text.includes('not listed')) warnings.push(text);
            warn(message, options);
          };
          return warnings;
        };

        it('a new graphic folder whose manifest fails in a file outside the folder is listed once that file is mended', async () => {
          await start();
          const url = server!.resolvedUrls!.local[0]!;
          const warnings = notListed();
          await new Promise((r) => setTimeout(r, 1000));
          mkdirSync(join(root, 'src/lib'));
          const data = join(root, 'src/lib/data.ts');
          writeFileSync(data, fails);
          const last = added(join(root, 'src/x/manifest.ts'));
          importsData();
          await last;
          // Every pass the new files queued has run, the file still broken:
          // only mending it can list the graphic now.
          await loadPage(url);
          await loadPage(url);
          expect(warnings.length).toBeGreaterThan(0);
          expect(await listed(url)).not.toContain('"x"');
          writeFileSync(data, 'export {};\n');
          await expect
            .poll(async () => {
              await loadPage(url);
              return listed(url);
            })
            .toContain('"x"');
        });

        it('a listed graphic whose manifest starts importing a file outside the folder that fails is checked again once that file is mended', async () => {
          const problems = await start();
          await new Promise((r) => setTimeout(r, 1000));
          mkdirSync(join(root, 'src/lib'));
          const data = join(root, 'src/lib/data.ts');
          writeFileSync(data, fails);
          write(
            'manifest.ts',
            `import '../lib/data.ts';\n${manifest('Hello')}`
          );
          await expect.poll(problems).toEqual(['data is broken']);
          writeFileSync(data, 'export {};\n');
          await expect.poll(problems).toEqual([]);
        });

        it('a new graphic folder that hung in a file outside it, which is removed and then put back mended, is listed', async () => {
          await start();
          const url = server!.resolvedUrls!.local[0]!;
          const warnings = notListed();
          await new Promise((r) => setTimeout(r, 1000));
          mkdirSync(join(root, 'src/lib'));
          const data = join(root, 'src/lib/data.ts');
          writeFileSync(data, hang);
          importsData();
          await expect.poll(() => warnings.length).toBeGreaterThan(0);
          expect(warnings[0]).toContain('did not finish within 10 s');
          expect(await listed(url)).not.toContain('"x"');
          // Removed: the import it brings fails on the missing file.
          rmSync(data);
          await expect.poll(() => warnings.length).toBe(2);
          expect(warnings[1]).not.toContain('did not finish');
          await loadPage(url);
          writeFileSync(data, 'export {};\n');
          await expect
            .poll(async () => {
              await loadPage(url);
              return listed(url);
            })
            .toContain('"x"');
        });
      });

      it('a hung folder whose import had read a file outside it that is gone since: page loads do not import it again (issue 1, item 145)', async () => {
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        const warnings: string[] = [];
        const warn = server!.config.logger.warn;
        server!.config.logger.warn = (message, options) => {
          const text = stripVTControlCharacters(message);
          if (text.includes('not listed')) warnings.push(text);
          warn(message, options);
        };
        await new Promise((r) => setTimeout(r, 1000));
        mkdirSync(join(root, 'src/lib'));
        const a = join(root, 'src/lib/a.ts');
        writeFileSync(a, 'export {};\n');
        const dir = join(root, 'src/x');
        const manifestOf = (imports: string) =>
          `${imports}await new Promise(() => {});\nexport default {};\n`;
        mkdirSync(dir);
        writeFileSync(
          join(dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        writeFileSync(
          join(dir, 'manifest.ts'),
          manifestOf("import '../lib/a.ts';\n")
        );
        await expect.poll(() => warnings.length).toBe(1);
        // a.ts removed: the import it brings fails on it, and keeps it as
        // gone.
        rmSync(a);
        await expect.poll(() => warnings.length).toBe(2);
        expect(warnings[1]).not.toContain('did not finish');
        // No longer importing it, the manifest hangs again: a.ts is among
        // the files it keeps, still gone.
        writeFileSync(join(dir, 'manifest.ts'), manifestOf(''));
        await expect.poll(() => warnings.length).toBe(3);
        expect(warnings[2]).toContain('did not finish within 10 s');
        await loadPage(url);
        await settled(url);
        // Nothing changed since, a.ts still gone: a page load doesn't
        // import it again, which would wait the timeout once more.
        const before = importsStarted(manifestIn('x'));
        for (let i = 0; i < 2; i++) {
          await loadPage(url);
          await settled(url);
        }
        expect(importsStarted(manifestIn('x'))).toEqual(before);
        expect(await listed(url)).not.toContain('"x"');
      });

      it('a hung folder whose graphic.ts is removed: page loads start no discovery pass (issue 1, item 136)', async () => {
        await start();
        const url = server!.resolvedUrls!.local[0]!;
        await new Promise((r) => setTimeout(r, 1000));
        const last = added(join(root, 'src/hang/manifest.ts'));
        const dir = hungGraphic('hang');
        await last;
        await loadPage(url);
        expect(await listed(url)).not.toContain('"hang"');
        const gone = new Promise<void>((resolve) => {
          const on = (f: string) => {
            if (normalizePath(f) !== normalizePath(join(dir, 'graphic.ts'))) {
              return;
            }
            server!.watcher.off('unlink', on);
            resolve();
          };
          server!.watcher.on('unlink', on);
        });
        rmSync(join(dir, 'graphic.ts'));
        await gone;
        // The pass the event queued.
        await loadPage(url);
        // Walks of src/: one per load to see whether the folders changed
        // (unseen()), and one more for each discovery pass.
        const src = normalizePath(join(root, 'src'));
        const fs = createRequire(import.meta.url)('node:fs') as {
          readdirSync: (...args: unknown[]) => unknown;
        };
        const readdir = fs.readdirSync;
        let walks = 0;
        fs.readdirSync = (...args: unknown[]) => {
          if (normalizePath(String(args[0])) === src) walks++;
          return readdir(...args);
        };
        syncBuiltinESMExports();
        try {
          for (let i = 0; i < 3; i++) await loadPage(url);
        } finally {
          fs.readdirSync = readdir;
          syncBuiltinESMExports();
        }
        expect(walks).toBe(3);

        // graphic.ts back, with a manifest that works: listed.
        writeFileSync(
          join(dir, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'hang', name: 'Hang', schema: gdd.object({}) });
`
        );
        writeFileSync(
          join(dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        await expect.poll(() => listed(url)).toContain('"hang"');
      });
    });

    it('lists a new graphic left out for a broken import once that file is mended, in a folder of its own', async () => {
      await start();
      const url = server!.resolvedUrls!.local[0]!;
      const ids = async () =>
        [
          ...(
            await (
              await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
            ).text()
          ).matchAll(/id: "([^"]+)"/g),
        ].map((m) => m[1]);
      const warnings: string[] = [];
      const warn = server!.config.logger.warn;
      server!.config.logger.warn = (message, options) => {
        warnings.push(stripVTControlCharacters(message));
        warn(message, options);
      };
      const dir = join(root, 'src/new');
      mkdirSync(join(dir, 'lib'), { recursive: true });
      writeFileSync(join(dir, 'lib/name.ts'), 'export const name = ;\n');
      // Vite's watcher reports nothing written in the first milliseconds
      // after listen(), before it watches src/: the manifest after that.
      await new Promise((r) => setTimeout(r, 1000));
      // The manifest first: no word about the graphic.ts not there yet.
      const seen = new Promise((r) =>
        server!.watcher.on('add', (f: string) => {
          if (f.endsWith('manifest.ts')) r(f);
        })
      );
      writeFileSync(
        join(dir, 'manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
import { name } from './lib/name.ts';
export default defineGraphic({ id: 'new', name, schema: gdd.object({}) });
`
      );
      await seen;
      // The problems wait for the discovery the manifest started.
      await fetch(new URL(PROBLEMS_PATH.slice(1), url));
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      await expect
        .poll(() => warnings.filter((w) => w.includes('not listed')).length)
        .toBe(1);
      expect(warnings.join('\n')).not.toContain('has no graphic.ts');
      expect(await ids()).toEqual(['card']);

      writeFileSync(join(dir, 'lib/name.ts'), "export const name = 'New';\n");
      await expect.poll(ids).toEqual(['card', 'new']);
    });

    it('runs no check or discovery queued just before it closes (issue 1, item 120)', async () => {
      await start();
      const s = server!;
      server = undefined;
      const logged: string[] = [];
      let closedAt: number | undefined;
      const after: string[] = [];
      for (const level of ['info', 'warn'] as const) {
        const log = s.config.logger[level];
        s.config.logger[level] = (message, options) => {
          logged.push(stripVTControlCharacters(message));
          if (closedAt !== undefined) after.push(message);
          log(message, options);
        };
      }
      const add = s.watcher.add.bind(s.watcher);
      s.watcher.add = (paths) => {
        if (closedAt !== undefined) after.push(`watch ${String(paths)}`);
        return add(paths);
      };
      const seen = (name: string) =>
        new Promise((r) =>
          s.watcher.on('all', (_event: string, f: string) => {
            if (f.endsWith(name)) r(f);
          })
        );
      // Vite's watcher reports nothing written in the first milliseconds
      // after listen(), before it watches src/: write after that.
      await new Promise((r) => setTimeout(r, 1000));
      // A new graphic, whose discovery is queued by its graphic.ts, and an
      // edit to the one there, whose check is queued by the event.
      const dir = join(root, 'src/new');
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'new', name: 'New', schema: gdd.object({}) });
`
      );
      await seen('new/manifest.ts');
      // The discovery the manifest started, which waits for graphic.ts.
      await new Promise((r) => setTimeout(r, 1000));
      const events = Promise.all([
        seen('new/graphic.ts'),
        seen('card/manifest.ts'),
      ]);
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      write('manifest.ts', manifest('x'));
      await events;
      await s.close();
      closedAt = Date.now();
      // Long enough for both to have ended and logged.
      await new Promise((r) => setTimeout(r, 3000));
      expect(after).toEqual([]);
      expect(logged.join('\n')).not.toMatch(/found "new"|would not build/);
    });

    it('makes one discovery pass for a burst of files under a folder it could not list (issue 1, item 122)', async () => {
      await start();
      const url = server!.resolvedUrls!.local[0]!;
      // Each pass imports the folder's manifest, which counts it and fails.
      const passes = join(root, 'passes.txt');
      writeFileSync(passes, '');
      const count = () => readFileSync(passes, 'utf8').length;
      const adds = { n: 0 };
      server!.watcher.on('add', () => adds.n++);
      // Vite's watcher reports nothing written in the first milliseconds
      // after listen(), before it watches src/: write after that.
      await new Promise((r) => setTimeout(r, 1000));
      const dir = join(root, 'src/broken');
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      writeFileSync(
        join(dir, 'manifest.ts'),
        `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(passes)}, 'x');
throw new Error('broken');
`
      );
      await expect.poll(count).toBeGreaterThan(0);
      await fetch(new URL(PROBLEMS_PATH.slice(1), url));
      writeFileSync(passes, '');
      adds.n = 0;
      for (let i = 0; i < 500; i++) writeFileSync(join(dir, `f${i}.txt`), '');
      await expect.poll(() => adds.n).toBe(500);
      // The problems wait for the passes queued.
      await fetch(new URL(PROBLEMS_PATH.slice(1), url));
      expect(count()).toBeGreaterThan(0);
      expect(count()).toBeLessThanOrEqual(3);
    });

    it('finds a graphic added while a discovery pass runs (issue 1, item 122)', async () => {
      await start();
      const url = server!.resolvedUrls!.local[0]!;
      const ids = async () =>
        [
          ...(
            await (
              await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
            ).text()
          ).matchAll(/id: "([^"]+)"/g),
        ].map((m) => m[1]);
      // Vite's watcher reports nothing written in the first milliseconds
      // after listen(), before it watches src/: write after that.
      await new Promise((r) => setTimeout(r, 1000));
      // A folder whose manifest takes a second to import, then fails: each
      // pass marks when it starts the import.
      const started = join(root, 'started.txt');
      writeFileSync(started, '');
      const dir = join(root, 'src/slow');
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      writeFileSync(
        join(dir, 'manifest.ts'),
        `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(started)}, 'x');
await new Promise((r) => setTimeout(r, 1000));
throw new Error('slow');
`
      );
      await expect
        .poll(() => readFileSync(started, 'utf8').length)
        .toBeGreaterThan(0);
      // While that pass waits on the import: the burst's events must queue
      // a pass after it, which finds the graphic.
      const added = join(root, 'src/zz');
      mkdirSync(added);
      writeFileSync(
        join(added, 'manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'zz', name: 'ZZ', schema: gdd.object({}) });
`
      );
      writeFileSync(
        join(added, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
      await expect.poll(ids).toEqual(['card', 'zz']);
    });

    it('draws placeholder pictures for the harness, in any size up to the limit', async () => {
      await start();
      const get = (path: string) =>
        fetch(new URL(path, server!.resolvedUrls!.local[0]!));

      for (const [width, height] of [
        [1920, 1080],
        [1, 1],
        [PLACEHOLDER_MAX, 7],
      ] as const) {
        const response = await get(placeholderPath(width, height));
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/svg+xml');
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        const svg = await response.text();
        expect(svg).toMatch(
          new RegExp(`^<svg [^>]*width="${width}" height="${height}"`)
        );
        expect(svg).toContain(`${width}×${height}`);
      }
      // A query, as a cache-buster would add, is not part of the path.
      expect((await get(`${placeholderPath(800, 450)}?v=2`)).status).toBe(200);

      for (const path of [
        `${PLACEHOLDER_PATH}0x10.svg`,
        `${PLACEHOLDER_PATH}${PLACEHOLDER_MAX + 1}x10.svg`,
        `${PLACEHOLDER_PATH}10x99999.svg`,
        `${PLACEHOLDER_PATH}010x10.svg`,
        `${PLACEHOLDER_PATH}10x10.png`,
        `${PLACEHOLDER_PATH}10x10.svg/x`,
        `${PLACEHOLDER_PATH}-1x10.svg`,
        PLACEHOLDER_PATH,
      ]) {
        const response = await get(path);
        expect(response.status, path).toBe(404);
        expect(await response.text(), path).toContain(
          `${PLACEHOLDER_PATH}<width>x<height>.svg, each 1 to ${PLACEHOLDER_MAX}`
        );
      }
    });
  });

  describe.each([
    { mode: 'found under src/', explicit: false },
    { mode: 'listed in the graphics option', explicit: true },
  ])(
    'the dev server started with graphics it cannot list, $mode',
    ({ explicit }) => {
      /** Sets the id of the graphic in src/`folder`, and makes it if new. */
      const graphic = (folder: string, id: string, imports = '') => {
        const dir = join(root, 'src', folder);
        const there = existsSync(dir);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
${imports}
export default defineGraphic({ id: '${id}', name: 'A', schema: gdd.object({}) });
`
        );
        if (!there) {
          writeFileSync(
            join(dir, 'graphic.ts'),
            'export default class extends HTMLElement {}\n'
          );
        }
      };
      let warnings: string[];
      let reloads: number;
      const start = async (folders: string[]) => {
        warnings = [];
        reloads = 0;
        const logger = createLogger('silent');
        logger.warn = (message) =>
          warnings.push(stripVTControlCharacters(message));
        server = await createServer({
          root,
          configFile: false,
          customLogger: logger,
          plugins: [
            taktful(
              explicit ? { graphics: folders.map((f) => `src/${f}`) } : {}
            ),
          ],
          server: { port: 0, strictPort: false },
          optimizeDeps: { noDiscovery: true, include: [] },
        });
        const send = server.ws.send.bind(server.ws);
        server.ws.send = ((...args: Parameters<typeof send>) => {
          if ((args[0] as { type?: string }).type === 'full-reload') reloads++;
          return send(...args);
        }) as typeof send;
        await server.listen();
      };
      /**
       * Vite's watcher reports nothing written in the first milliseconds
       * after listen(), before it watches src/: an edit after this gets its
       * event.
       */
      const watching = () => new Promise((r) => setTimeout(r, 1000));
      const get = (path: string) =>
        fetch(new URL(path, server!.resolvedUrls!.local[0]!));
      /** The harness's list, which starts no look for graphics by itself. */
      const ids = async () =>
        [
          ...(
            await (await get('/@id/__x00__virtual:taktful/graphics')).text()
          ).matchAll(/id: "([^"]+)"/g),
        ].map((m) => m[1]);
      const notListed = async () =>
        (await (await get(NOT_LISTED_PATH)).json()) as NotListed[];
      const checked = async () =>
        Object.keys(
          ((await (await get(PROBLEMS_PATH)).json()) as ProblemsSnapshot)
            .graphics
        ).sort();

      it('lists the others when one is broken, and that one once it is mended', async () => {
        const data = join(root, 'src/shared/data.ts');
        writeFileSync(data, "throw new Error('no data');\n");
        graphic('broken', 'broken', "import '../shared/data.ts';");
        await start(['broken', 'card']);
        expect((await get('/')).status).toBe(200);
        expect(await ids()).toEqual(['card']);
        expect(await checked()).toEqual(['card']);
        // The error names no file: the one it was thrown in is added.
        const why = 'no data (in src/shared/data.ts)';
        expect(await notListed()).toEqual([
          { folder: 'src/broken', kind: 'import', why },
        ]);
        expect(warnings).toEqual([`taktful: src/broken not listed: ${why}`]);

        // In a file outside its folder, which it had read at start.
        await watching();
        writeFileSync(data, 'export {};\n');
        await expect.poll(ids).toEqual(['broken', 'card']);
        expect(await notListed()).toEqual([]);
        expect(await checked()).toEqual(['broken', 'card']);
        expect(reloads).toBeGreaterThan(0);
      });

      it('tells the page of a folder added that it can’t list, one without its graphic.ts too', async () => {
        await start(['card', 'half', 'odd']);
        // With the option, the two are missing at the start already.
        const atStart = [...warnings];
        let told: NotListed[] = [];
        const why = (folder: string) =>
          told.find((left) => left.folder === folder)?.why;
        const send = server!.ws.send.bind(server!.ws);
        server!.ws.send = ((...args: Parameters<typeof send>) => {
          if (args[0] === NOT_LISTED_EVENT) told = args[1] as NotListed[];
          return send(...args);
        }) as typeof send;
        await watching();
        const half = join(root, 'src/half');
        mkdirSync(half);
        writeFileSync(
          join(half, 'manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'half', name: 'Half', schema: gdd.object({}) });
`
        );
        await expect.poll(() => why('src/half')).toBe('has no graphic.ts');
        // Not in the terminal: most likely the file is saved next.
        expect(warnings).toEqual(atStart);

        graphic('odd', 'odd', "throw new Error('no data');");
        await expect.poll(() => why('src/odd')).toContain('no data');
        expect(why('src/half')).toBe('has no graphic.ts');

        writeFileSync(
          join(half, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        graphic('odd', 'odd');
        await expect.poll(() => told).toEqual([]);
        expect(await ids()).toEqual(['card', 'half', 'odd']);
      });

      it('finds one mended without a watcher event once the page loads', async () => {
        const data = join(root, 'src/shared/data.ts');
        writeFileSync(data, "throw new Error('no data');\n");
        graphic('outside', 'outside', "import '../shared/data.ts';");
        graphic('inside', 'inside', "throw new Error('not yet');");
        await start(['card', 'inside', 'outside']);
        const emit = server!.watcher.emit.bind(server!.watcher);
        server!.watcher.emit = ((event: string, ...args: unknown[]) =>
          args.some((a) => typeof a === 'string' && a.includes('/src/'))
            ? false
            : emit(event, ...args)) as typeof emit;
        expect(await ids()).toEqual(['card']);
        graphic('inside', 'inside');
        await get('/');
        expect(await ids()).toEqual(['card', 'inside']);
        writeFileSync(data, 'export {};\n');
        await get('/');
        expect(await ids()).toEqual(['card', 'inside', 'outside']);
        expect(await notListed()).toEqual([]);
      });

      it('serves the page when all are broken, and lists each once it is mended', async () => {
        write('manifest.ts', 'export default = ;\n');
        graphic('missing', 'missing', "import '../shared/gone.ts';");
        graphic('no-module', 'no-module');
        rmSync(join(root, 'src/no-module/graphic.ts'));
        await start(['card', 'missing', 'no-module']);
        expect((await get('/')).status).toBe(200);
        expect(await ids()).toEqual([]);
        expect(await checked()).toEqual([]);
        const left = await notListed();
        expect(left).toEqual([
          {
            folder: 'src/card',
            kind: 'import',
            why: expect.stringContaining('src/card/manifest.ts:1'),
          },
          {
            folder: 'src/missing',
            kind: 'import',
            why: expect.stringContaining('../shared/gone.ts'),
          },
          { folder: 'src/no-module', kind: 'import', why: 'has no graphic.ts' },
        ]);
        // For the page as for a terminal without colours.
        for (const { why } of left) {
          expect(why).toBe(stripVTControlCharacters(why));
        }

        await watching();
        write('manifest.ts', manifest('Hello'));
        await expect.poll(ids).toEqual(['card']);
        // A file no import could read, so only its arrival tells.
        write('../shared/gone.ts', 'export {};\n');
        await expect.poll(ids).toEqual(['card', 'missing']);
        writeFileSync(
          join(root, 'src/no-module/graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        await expect.poll(ids).toEqual(['card', 'missing', 'no-module']);
        expect(await notListed()).toEqual([]);
      });

      describe.each([
        {
          clash: 'one id',
          id: 'card',
          why: 'two graphics with id "card": src/card and src/twin',
        },
        {
          clash: 'one output file',
          id: 'Card',
          why: 'graphics "card" (src/card) and "Card" (src/twin) would both be built as Card.mjs; give one another id',
        },
      ])('two with $clash', ({ id, why }) => {
        beforeEach(async () => {
          graphic('twin', id);
          await start(['card', 'twin']);
          expect((await get('/')).status).toBe(200);
          expect(await ids()).toEqual(['card']);
          expect(await notListed()).toEqual([
            { folder: 'src/twin', kind: 'collision', why },
          ]);
          await watching();
        });

        it('mended in the one left out', async () => {
          graphic('twin', 'twin');
          await expect.poll(ids).toEqual(['card', 'twin']);
          expect(await notListed()).toEqual([]);
        });

        it('mended in the one listed', async () => {
          graphic('card', 'first');
          await expect.poll(ids).toEqual([id, 'first'].sort());
          expect(await notListed()).toEqual([]);
          expect(await checked()).toEqual([id, 'first'].sort());
          expect(reloads).toBeGreaterThan(0);
        });

        it('mended by removing the one listed', async () => {
          rmSync(join(root, 'src/card'), { recursive: true });
          // The ids alone may be the same before the server has seen it.
          await expect.poll(notListed).toEqual(
            // The option still names the folder.
            explicit
              ? [
                  {
                    folder: 'src/card',
                    kind: 'import',
                    why: 'has no manifest.ts',
                  },
                ]
              : []
          );
          expect(await ids()).toEqual([id]);
        });

        it('mended without a watcher event, by asking for the problems', async () => {
          const emit = server!.watcher.emit.bind(server!.watcher);
          server!.watcher.emit = ((event: string, ...args: unknown[]) =>
            args.some((a) => typeof a === 'string' && a.includes('/src/'))
              ? false
              : emit(event, ...args)) as typeof emit;
          graphic('card', 'first');
          // The answer waits for the look the check starts.
          expect(await checked()).toEqual([id, 'first'].sort());
          expect(await ids()).toEqual([id, 'first'].sort());
        });
      });

      it('leaves out a listed one whose id becomes another graphic’s, until it changes back', async () => {
        graphic('twin', 'twin');
        await start(['card', 'twin']);
        expect(await ids()).toEqual(['card', 'twin']);
        await watching();
        graphic('twin', 'card');
        await expect.poll(ids).toEqual(['card']);
        expect(await notListed()).toEqual([
          {
            folder: 'src/twin',
            kind: 'collision',
            why: 'two graphics with id "card": src/card and src/twin',
          },
        ]);
        expect(reloads).toBeGreaterThan(0);
        graphic('twin', 'twin');
        await expect.poll(ids).toEqual(['card', 'twin']);
        expect(await notListed()).toEqual([]);
      });

      it('waits one timeout for two that hang at start, and lists each once it is mended', async () => {
        const hang = 'await new Promise(() => {});';
        graphic('a', 'a', hang);
        graphic('b', 'b', hang);
        const a = normalizePath(join(root, 'src/a/manifest.ts'));
        const b = normalizePath(join(root, 'src/b/manifest.ts'));
        await start(['a', 'b', 'card']);
        // Both started before either's limit, and neither again after it.
        // The start was done before a second limit: it waited only one.
        expect(importLog.filter(({ id }) => id === a || id === b)).toEqual([
          { at: 'start', id: a },
          { at: 'start', id: b },
          { at: 'limit', id: a },
          { at: 'limit', id: b },
        ]);
        expect(await ids()).toEqual(['card']);
        const why = (folder: string) =>
          `the import of ${normalizePath(root)}/src/${folder}/manifest.ts did not finish within 10 s`;
        expect(await notListed()).toEqual([
          { folder: 'src/a', kind: 'import', why: why('a') },
          { folder: 'src/b', kind: 'import', why: why('b') },
        ]);
        // Neither changed: the page doesn't import them again. The list
        // waits for any look for graphics still running or queued.
        await get('/');
        await notListed();
        expect(importsStarted(a, b)).toEqual([a, b]);
        await watching();
        // b hangs still, and is not imported again with a.
        graphic('a', 'a');
        await expect.poll(ids).toEqual(['a', 'card']);
        // Nor by the next page load.
        await get('/');
        expect(await notListed()).toEqual([
          { folder: 'src/b', kind: 'import', why: why('b') },
        ]);
        expect(importsStarted(b)).toEqual([b]);
        graphic('b', 'b');
        await expect.poll(ids).toEqual(['a', 'b', 'card']);
      });

      it('lists one whose checks throw, and says so', async () => {
        // Written by hand, without the parts defineGraphic() fills in.
        const dir = join(root, 'src/bare');
        mkdirSync(dir);
        writeFileSync(
          join(dir, 'manifest.ts'),
          "export default { id: 'bare', schema: { type: 'object' } };\n"
        );
        writeFileSync(
          join(dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        await start(['bare', 'card']);
        expect(await ids()).toEqual(['bare', 'card']);
        expect(await (await get(PROBLEMS_PATH)).json()).toMatchObject({
          graphics: {
            bare: {
              problems: [expect.stringMatching(/^the checks stopped: /)],
            },
            card: { problems: [] },
          },
        });
      });
    }
  );

  describe('the graphics option in dev', () => {
    const card = `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: 'late', name: 'Late', schema: gdd.object({}) });
`;
    const start = async (at: string, graphics: string[]) => {
      server = await createServer({
        root: at,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful({ graphics })],
        server: { port: 0, strictPort: false },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      await server.listen();
      const url = server.resolvedUrls!.local[0]!;
      await new Promise((r) => setTimeout(r, 1000));
      return async () =>
        [
          ...(
            await (
              await fetch(new URL('/@id/__x00__virtual:taktful/graphics', url))
            ).text()
          ).matchAll(/id: "([^"]+)"/g),
        ].map((m) => m[1]);
    };

    it('lists a folder made after the start, drops it when it is removed, and leaves others alone', async () => {
      const ids = await start(root, ['src/card', 'graphics/late', 'src/card/']);
      expect(await ids()).toEqual(['card']);
      const add = (dir: string, text: string) => {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, 'manifest.ts'), text);
        writeFileSync(
          join(root, dir, 'graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
      };
      add('src/other', card.replace("'late'", "'other'"));
      add('graphics/late', card);
      await expect.poll(ids).toEqual(['card', 'late']);
      rmSync(join(root, 'graphics'), { recursive: true });
      await expect.poll(ids).toEqual(['card']);
      add('graphics/late', card);
      await expect.poll(ids).toEqual(['card', 'late']);
    });

    it('lists a folder outside the project once it is mended', async () => {
      mkdirSync(join(root, 'app'));
      write('manifest.ts', 'export default {};\n');
      const ids = await start(join(root, 'app'), ['../src/card']);
      expect(await ids()).toEqual([]);
      write('manifest.ts', card);
      await expect.poll(ids).toEqual(['late']);
    });
  });

  it('a build lists every graphic’s problems before it fails', async () => {
    const graphic = (folder: string, text: string) => {
      mkdirSync(join(root, 'src', folder));
      writeFileSync(join(root, 'src', folder, 'manifest.ts'), text);
      writeFileSync(
        join(root, 'src', folder, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
    };
    graphic('broken', "throw new Error('no data');\n");
    graphic('lost', "import './gone.ts';\nexport default {};\n");
    write('manifest.ts', manifest('x'));
    graphic('twin', manifest('y'));
    graphic('upper', manifest('Hello').replace("id: 'card'", "id: 'Card'"));
    const error = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
    }).then(
      () => undefined,
      (e: Error) => e
    );
    const refused = (folder: string) =>
      new RegExp(
        `\\n\\n${folder}: "card" cannot be built:\\n {2}- the defaults do not match the schema: title`
      );
    const text = stripVTControlCharacters(error!.message);
    expect(text).toContain(
      'taktful: graphics that could not be imported:\n  - src/broken: no data (in src/broken/manifest.ts)\n  - src/lost: Failed to load url ./gone.ts'
    );
    expect(text).toContain(
      `

graphics that cannot be built together:
  - two graphics with id "card": src/card and src/twin
  - graphics "card" (src/card) and "Card" (src/upper) would both be built as Card.mjs; give one another id
`
    );
    expect(text).toMatch(refused('src/card'));
    expect(text).toMatch(refused('src/twin'));
    expect(text).not.toContain('src/upper: ');
    expect(existsSync(join(root, 'dist'))).toBe(false);
  });

  it('has no placeholder pictures in the build or on the preview server', async () => {
    const { output } = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
    })) as { output: { code?: string; source?: unknown }[] };
    for (const file of output) {
      expect(String(file.code ?? file.source)).not.toContain(PLACEHOLDER_PATH);
    }
    const server = await preview({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
      preview: { port: 0, strictPort: false },
    });
    try {
      const response = await fetch(
        new URL(placeholderPath(100, 100), server.resolvedUrls!.local[0]!)
      );
      expect(response.headers.get('content-type')).not.toBe('image/svg+xml');
      expect(await response.text()).not.toContain('<svg');
    } finally {
      await server.close();
    }
  });

  it('refuses to build, with every problem', async () => {
    write('manifest.ts', manifest('x'));
    writeFileSync(join(root, 'src/card/thumbnail.svg'), '<svg/>');
    await expect(
      build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        build: { write: false },
      })
    ).rejects.toThrow(
      /"card" cannot be built:\n {2}- the defaults do not match the schema: title.*\n {2}- thumbnail\.svg: a thumbnail is PNG/
    );
  });

  it('refuses a "/" in the id of a descriptor not from defineGraphic(), as defineGraphic() does', async () => {
    // defineGraphic() would throw; a descriptor written by hand has every
    // key the plugin looks for.
    write(
      'manifest.ts',
      `import { gdd } from '@taktful/schema';
export default { id: 'a/b', name: 'Card', schema: gdd.object({}), customActions: [] };
`
    );
    await expect(
      build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        build: { write: false },
      })
    ).rejects.toThrow(
      /manifest\.ts: id "a\/b" contains "\/"; the OGraf spec says .*except "\/" \(forward slash\)".*\/graphics\/\{graphicId\}$/
    );
  });

  it('builds a graphic in a nested folder, with its thumbnail', async () => {
    nested();
    const { output } = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
      build: { write: false },
    })) as { output: { fileName: string; source?: unknown }[] };
    const names = output.map((file) => file.fileName);
    expect(names).toEqual(
      expect.arrayContaining([
        'card.mjs',
        'card.ograf.json',
        'lower-third.mjs',
        'lower-third.ograf.json',
      ])
    );
    const manifest = JSON.parse(
      String(
        output.find((f) => f.fileName === 'lower-third.ograf.json')?.source
      )
    );
    expect(manifest).toMatchObject({
      id: 'lower-third',
      main: 'lower-third.mjs',
      thumbnails: [
        {
          file: expect.stringMatching(
            /^assets\/lower-third-thumbnail-.+\.png$/
          ),
          resolution: { width: 37, height: 21 },
        },
      ],
    });
    expect(names).toContain(manifest.thumbnails[0].file);
  });

  // Issue 1, item 63: ografThumbnail() reads each graphic's folder here.
  it("lists each graphic's id and folder in taktful-graphics.json, found or given in the graphics option", async () => {
    nested();
    const listOf = async (options?: { graphics: string[] }) => {
      const { output } = (await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful(options)],
        build: { write: false },
      })) as { output: { fileName: string; source?: unknown }[] };
      return JSON.parse(
        String(
          output.find((f) => f.fileName === 'taktful-graphics.json')?.source
        )
      );
    };
    expect(await listOf()).toEqual({
      graphics: [
        { id: 'card', folder: 'src/card' },
        { id: 'lower-third', folder: 'src/news/lower-third' },
      ],
    });
    cpSync(join(root, 'src/news/lower-third'), join(root, 'elsewhere/lt'), {
      recursive: true,
    });
    cpSync(join(root, 'src/news/shared'), join(root, 'elsewhere/shared'), {
      recursive: true,
    });
    expect(await listOf({ graphics: ['elsewhere/lt'] })).toEqual({
      graphics: [{ id: 'lower-third', folder: 'elsewhere/lt' }],
    });
  });

  describe('the build target', () => {
    /** The build.target Vite resolves, with `target` in the project's config. */
    const resolvedTarget = async (target?: string) => {
      let resolved: unknown;
      await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          taktful(),
          {
            name: 'read-target',
            configResolved(config) {
              resolved = config.build.target;
            },
          },
        ],
        build: { write: false, ...(target !== undefined && { target }) },
      });
      return resolved;
    };

    it('is Chromium 115 when the project sets none', async () => {
      expect(await resolvedTarget()).toBe('chrome115');
    });

    it("is the project's own when it sets one", async () => {
      expect(await resolvedTarget('chrome107')).toBe('chrome107');
    });
  });

  it('puts an npm package in a chunk of its own, loaded only where it is used', async () => {
    // A package only the card imports; both graphics import taktful.
    mkdirSync(join(root, 'node_modules/fake-lib'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules/fake-lib/package.json'),
      JSON.stringify({ name: 'fake-lib', type: 'module', main: 'index.js' })
    );
    writeFileSync(
      join(root, 'node_modules/fake-lib/index.js'),
      "export const marker = 'FAKE_LIB_MARKER';\n"
    );
    write(
      'graphic.ts',
      `import { html } from '@taktful/core';
import { marker } from 'fake-lib';
export default class extends HTMLElement { a = html\`<b>\${marker}</b>\`; }
`
    );
    mkdirSync(join(root, 'src/plain'));
    writeFileSync(
      join(root, 'src/plain/manifest.ts'),
      manifest('Hello').replace("id: 'card'", "id: 'plain'")
    );
    writeFileSync(
      join(root, 'src/plain/graphic.ts'),
      `import { html } from '@taktful/core';
export default class extends HTMLElement { a = html\`<i>plain</i>\`; }
`
    );
    const { output } = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
      build: { write: false },
    })) as {
      output: { fileName: string; code?: string; imports?: string[] }[];
    };
    const chunk = (name: string) => output.find((f) => f.fileName === name)!;
    const lib = output.find((f) => /^chunks\/fake-lib\./.test(f.fileName));
    expect(lib?.code).toContain('FAKE_LIB_MARKER');
    // The card imports it; the plain graphic, and the runtime, do not.
    expect(chunk('card.mjs').imports).toContain(lib!.fileName);
    const plain = chunk('plain.mjs').imports ?? [];
    expect(plain).not.toContain(lib!.fileName);
    for (const name of plain) {
      expect(chunk(name).code).not.toContain('FAKE_LIB_MARKER');
    }
  });

  it('names a scoped package chunk with the + Rolldown writes as _', async () => {
    // packageChunk() names it 'fake-scope+fake-lib'; Rolldown and
    // chunkFileName() write the `+` as `_`. chunkName() depends on the `_`.
    mkdirSync(join(root, 'node_modules/@fake-scope/fake-lib'), {
      recursive: true,
    });
    writeFileSync(
      join(root, 'node_modules/@fake-scope/fake-lib/package.json'),
      JSON.stringify({
        name: '@fake-scope/fake-lib',
        type: 'module',
        main: 'index.js',
      })
    );
    writeFileSync(
      join(root, 'node_modules/@fake-scope/fake-lib/index.js'),
      "export const marker = 'SCOPED_LIB_MARKER';\n"
    );
    write(
      'graphic.ts',
      `import { marker } from '@fake-scope/fake-lib';
export default class extends HTMLElement { a = marker; }
`
    );
    const { output } = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [taktful()],
      build: { write: false },
    })) as { output: { fileName: string; code?: string }[] };
    const lib = output.find((f) => f.code?.includes('SCOPED_LIB_MARKER'));
    expect(lib?.fileName).toMatch(/^chunks\/fake-scope_fake-lib\.[^./]+\.mjs$/);
    expect(chunkName(lib!.fileName)).toBe('fake-scope_fake-lib');
  });

  /** A package in the project's node_modules whose index.js is `code`. */
  const fakePackage = (name: string, code: string) => {
    const dir = join(root, 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name, type: 'module', main: 'index.js' })
    );
    writeFileSync(join(dir, 'index.js'), code);
  };
  const buildOutput = async (options?: Parameters<typeof taktful>[0]) =>
    (
      (await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful(options)],
        build: { write: false },
      })) as {
        output: { fileName: string; code?: string; imports?: string[] }[];
      }
    ).output;

  it('names the chunk of an old npm name with only safe characters', async () => {
    // Old npm names may hold `~`, `!`, `'`, `(`, `)` and `*`.
    fakePackage(
      "fake~lib!'(x)*",
      "export const a = () => 'OLD_NAME_MARKER' + globalThis.x;\n"
    );
    fakePackage(
      '@fake~scope/lib(x)',
      "export const b = () => 'OLD_SCOPED_MARKER' + globalThis.x;\n"
    );
    write(
      'graphic.ts',
      `import { a } from "fake~lib!'(x)*";
import { b } from '@fake~scope/lib(x)';
export default class extends HTMLElement { a = [a(), b()]; }
`
    );
    const output = await buildOutput();
    const file = (marker: string) =>
      output.find((f) => f.code?.includes(marker))!.fileName;
    expect(file('OLD_NAME_MARKER')).toMatch(
      /^chunks\/fake_lib___x__\.[^./]+\.mjs$/
    );
    expect(chunkName(file('OLD_NAME_MARKER'))).toBe('fake_lib___x__');
    expect(file('OLD_SCOPED_MARKER')).toMatch(
      /^chunks\/fake_scope_lib_x_\.[^./]+\.mjs$/
    );
    expect(chunkName(file('OLD_SCOPED_MARKER'))).toBe('fake_scope_lib_x_');
    for (const f of output) {
      expect(f.fileName).toMatch(/^[A-Za-z0-9._/-]+$/);
    }
  });

  it('keeps packages whose names clean alike in chunks and files of their own', async () => {
    // All four are `fake_lib` once cleaned. Two hold the same code, so even
    // their hashes would match; each graphic imports one of them.
    const same = 'export const m = () => globalThis.fakeLib;\n';
    fakePackage('fake(lib', same);
    fakePackage('fake_lib', same);
    fakePackage(
      'fake~lib',
      "export const m = () => 'TILDE_MARKER' + globalThis.x;\n"
    );
    fakePackage(
      '@fake/lib',
      "export const m = () => 'SCOPED_MARKER' + globalThis.x;\n"
    );
    write(
      'graphic.ts',
      `import { m as a } from 'fake(lib';
import { m as b } from 'fake~lib';
import { m as c } from '@fake/lib';
export default class extends HTMLElement { a = [a(), b(), c()]; }
`
    );
    mkdirSync(join(root, 'src/plain'));
    writeFileSync(
      join(root, 'src/plain/manifest.ts'),
      manifest('Hello').replace("id: 'card'", "id: 'plain'")
    );
    writeFileSync(
      join(root, 'src/plain/graphic.ts'),
      `import { m } from 'fake_lib';
export default class extends HTMLElement { a = m(); }
`
    );
    const output = await buildOutput();
    const libs = output.filter((f) => chunkName(f.fileName) === 'fake_lib');
    expect(libs).toHaveLength(4);
    expect(new Set(libs.map((f) => f.fileName.toLowerCase())).size).toBe(4);
    const chunk = (name: string) => output.find((f) => f.fileName === name)!;
    const card = chunk('card.mjs').imports!;
    const plain = chunk('plain.mjs').imports!;
    // The card's three, and the plain graphic's one, with the same code as
    // one of the card's but a file of its own.
    expect(libs.filter((f) => card.includes(f.fileName))).toHaveLength(3);
    expect(libs.filter((f) => plain.includes(f.fileName))).toHaveLength(1);
    const [own] = libs.filter((f) => plain.includes(f.fileName));
    const twin = libs.find(
      (f) => f !== own && f.code?.includes('globalThis.fakeLib')
    );
    expect(card).toContain(twin!.fileName);
    for (const marker of ['TILDE_MARKER', 'SCOPED_MARKER']) {
      expect(libs.filter((f) => f.code?.includes(marker))).toHaveLength(1);
    }
  });

  describe('chunks.merge', () => {
    /** Three packages that do not import each other, and two graphics. */
    const project = () => {
      for (const name of ['fake-a', '@fake/b', 'fake-c']) {
        const marker = `${name.replace(/\W/g, '_').toUpperCase()}_MARKER`;
        fakePackage(
          name,
          `export const m = () => '${marker}' + globalThis.x;\n`
        );
      }
      write(
        'graphic.ts',
        `import { m as a } from 'fake-a';
import { m as b } from '@fake/b';
import { m as c } from 'fake-c';
export default class extends HTMLElement { a = [a(), b(), c()]; }
`
      );
      mkdirSync(join(root, 'src/plain'));
      writeFileSync(
        join(root, 'src/plain/manifest.ts'),
        manifest('Hello').replace("id: 'card'", "id: 'plain'")
      );
      writeFileSync(
        join(root, 'src/plain/graphic.ts'),
        `import { m } from '@fake/b';
export default class extends HTMLElement { a = m(); }
`
      );
    };
    type Output = Awaited<ReturnType<typeof buildOutput>>;
    const fileWith = (output: Output, marker: string) =>
      output.filter((f) => f.code?.includes(marker)).map((f) => f.fileName);

    it('without it, keeps a chunk per package', async () => {
      project();
      const output = await buildOutput();
      expect(fileWith(output, 'FAKE_A_MARKER')).toEqual([
        expect.stringMatching(/^chunks\/fake-a\./),
      ]);
      expect(fileWith(output, '_FAKE_B_MARKER')).toEqual([
        expect.stringMatching(/^chunks\/fake_b\./),
      ]);
      expect(fileWith(output, 'FAKE_C_MARKER')).toEqual([
        expect.stringMatching(/^chunks\/fake-c\./),
      ]);
    });

    it('builds the packages of a list into one chunk, named after the first', async () => {
      project();
      const output = await buildOutput({
        chunks: { merge: [['@fake/b', 'fake-a']] },
      });
      const merged = output.filter((f) => chunkName(f.fileName) === 'fake_b');
      expect(merged).toHaveLength(1);
      const [chunk] = merged;
      expect(chunk!.fileName).toMatch(/^chunks\/fake_b\.[^./]+\.mjs$/);
      expect(fileWith(output, 'FAKE_A_MARKER')).toEqual([chunk!.fileName]);
      expect(fileWith(output, '_FAKE_B_MARKER')).toEqual([chunk!.fileName]);
      expect(output.some((f) => chunkName(f.fileName) === 'fake-a')).toBe(
        false
      );
      // A package not listed keeps its own.
      expect(fileWith(output, 'FAKE_C_MARKER')).toEqual([
        expect.stringMatching(/^chunks\/fake-c\./),
      ]);
      // Both graphics load the merged chunk, the plain one for @fake/b.
      for (const id of ['card', 'plain']) {
        const entry = output.find((f) => f.fileName === `${id}.mjs`)!;
        expect(entry.imports).toContain(chunk!.fileName);
      }
    });

    it.each([
      ['gsap'],
      ['taktful'],
      ['@taktful/core'],
      ['@taktful/schema'],
      ['@taktful/tempo'],
    ])('refuses %s, whose chunk the instances share', (name) => {
      expect(() => taktful({ chunks: { merge: [['fake-a', name]] } })).toThrow(
        `taktful: chunks.merge cannot take ${name}: taktful's packages and GSAP keep chunks of their own`
      );
    });

    it('refuses an empty list and a package listed twice', () => {
      expect(() => taktful({ chunks: { merge: [[]] } })).toThrow(
        'taktful: chunks.merge holds an empty list'
      );
      expect(() =>
        taktful({ chunks: { merge: [['fake-a'], ['fake-c', 'fake-a']] } })
      ).toThrow('taktful: chunks.merge lists fake-a twice');
    });
  });

  describe('the runtime and animation library chunks', () => {
    type Output = {
      fileName: string;
      code?: string;
      imports?: string[];
      modules?: Record<string, unknown>;
    }[];
    const graphic = (id: string, code: string) => {
      mkdirSync(join(root, 'src', id), { recursive: true });
      writeFileSync(
        join(root, 'src', id, 'manifest.ts'),
        manifest('Hello').replace("id: 'card'", `id: '${id}'`)
      );
      writeFileSync(join(root, 'src', id, 'graphic.ts'), code);
    };
    const named = (output: Output, name: string) =>
      output.filter((f) => chunkName(f.fileName) === name);

    it('match a published build of @taktful/core and its adapters, wherever their exports point', async () => {
      // As npm would install them: built files in dist/, exports with
      // conditions, and the adapters importing core's entry.
      const publish = (name: string, files: Record<string, string>) => {
        const dir = join(root, 'node_modules', name);
        mkdirSync(join(dir, 'dist'), { recursive: true });
        writeFileSync(
          join(dir, 'package.json'),
          JSON.stringify({
            name,
            type: 'module',
            exports: {
              '.': { types: './dist/index.d.ts', import: './dist/index.js' },
            },
          })
        );
        for (const [file, code] of Object.entries(files)) {
          writeFileSync(join(dir, 'dist', file), code);
        }
      };
      publish('@taktful/core', {
        'shared.js':
          "export const shared = () => 'CORE_SHARED' + globalThis.x;\n",
        'index.js':
          "import { shared } from './shared.js';\nexport const core = () => 'CORE_INDEX' + shared();\n",
      });
      publish('@taktful/waapi-adapter', {
        'index.js':
          "import { core } from '@taktful/core';\nexport const waapi = () => 'WAAPI_ADAPTER' + core();\n",
      });
      for (const [file, lib] of [
        ['gsap', 'gsap'],
        ['tempo', '@taktful/tempo'],
      ] as const) {
        const marker = `${file.toUpperCase()}_ANIMATOR`;
        publish(`@taktful/${file}-adapter`, {
          'index.js': `import { core } from '@taktful/core';
import { lib } from '${lib}';
export const animator = () => '${marker}' + core() + lib();
`,
        });
        fakePackage(
          lib,
          `export const lib = () => 'LIB_${file.toUpperCase()}' + globalThis.x;\n`
        );
      }
      graphic(
        'card',
        `import { core } from '@taktful/core';
import { animator } from '@taktful/gsap-adapter';
import { waapi } from '@taktful/waapi-adapter';
export default class extends HTMLElement { a = [core(), animator(), waapi()]; }
`
      );
      graphic(
        'tick',
        `import { animator } from '@taktful/tempo-adapter';
export default class extends HTMLElement { a = animator(); }
`
      );
      const output = (await buildOutput()) as Output;
      const only = (name: string) => {
        const chunks = named(output, name);
        expect(chunks).toHaveLength(1);
        return chunks[0]!;
      };
      const runtime = only('runtime').code;
      expect(runtime).toContain('CORE_INDEX');
      expect(runtime).toContain('CORE_SHARED');
      expect(runtime).toContain('WAAPI_ADAPTER');
      for (const [name, file] of [
        ['gsap', 'GSAP'],
        ['tempo', 'TEMPO'],
      ]) {
        expect(runtime).not.toContain(`${file}_ANIMATOR`);
        expect(only(name!).code).toContain(`${file}_ANIMATOR`);
        expect(only(name!).code).toContain(`LIB_${file}`);
      }
      // A graphic loads only the library it uses.
      const imports = (id: string) =>
        output.find((f) => f.fileName === `${id}.mjs`)!.imports!;
      expect(imports('card')).toContain(only('gsap').fileName);
      expect(imports('tick')).not.toContain(only('gsap').fileName);
      expect(imports('tick')).not.toContain(only('runtime').fileName);
    });

    it("match this repository's packages", async () => {
      graphic(
        'card',
        `import { html } from '@taktful/core';
import { gsapAnimator } from '@taktful/gsap-adapter';
import { waapiAnimator } from '@taktful/waapi-adapter';
export default class extends HTMLElement { a = [html, gsapAnimator, waapiAnimator]; }
`
      );
      const output = (await buildOutput()) as Output;
      const modules = (name: string) =>
        named(output, name).flatMap((f) => Object.keys(f.modules ?? {}));
      expect(modules('runtime')).toContainEqual(
        expect.stringMatching(/\/packages\/html\/src\/index\.ts$/)
      );
      expect(modules('runtime')).toContainEqual(
        expect.stringMatching(/\/packages\/waapi-adapter\/src\/waapi\.ts$/)
      );
      expect(modules('gsap')).toContainEqual(
        expect.stringMatching(/\/packages\/gsap-adapter\/src\/gsap\.ts$/)
      );
      expect(modules('gsap')).toContainEqual(
        expect.stringMatching(/\/node_modules\/gsap\//)
      );
    });

    it("leave a project's own packages/core to the project", async () => {
      // A monorepo of graphics may have its own packages/core, or
      // packages/gsap-adapter.
      mkdirSync(join(root, 'packages/core/src'), { recursive: true });
      writeFileSync(
        join(root, 'packages/core/src/index.ts'),
        "export const own = () => 'OWN_CORE' + globalThis.x;\n"
      );
      mkdirSync(join(root, 'packages/gsap-adapter/src'), { recursive: true });
      writeFileSync(
        join(root, 'packages/gsap-adapter/src/index.ts'),
        "export const adapter = () => 'OWN_GSAP_ADAPTER' + globalThis.x;\n"
      );
      mkdirSync(join(root, 'packages/schema/src'), { recursive: true });
      writeFileSync(
        join(root, 'packages/schema/src/index.ts'),
        "export const schema = () => 'OWN_SCHEMA' + globalThis.x;\n"
      );
      graphic(
        'card',
        `import { own } from '../../packages/core/src/index.ts';
import { adapter } from '../../packages/gsap-adapter/src/index.ts';
import { schema } from '../../packages/schema/src/index.ts';
export default class extends HTMLElement { a = [own(), adapter(), schema()]; }
`
      );
      const output = (await buildOutput()) as Output;
      for (const marker of ['OWN_CORE', 'OWN_GSAP_ADAPTER', 'OWN_SCHEMA']) {
        expect(output.find((f) => f.code?.includes(marker))?.fileName).toBe(
          'card.mjs'
        );
      }
    });
  });

  describe('ids that are not file names', () => {
    const graphic = (dir: string, id: string) => {
      mkdirSync(join(root, 'src', dir), { recursive: true });
      writeFileSync(
        join(root, 'src', dir, 'manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({
  id: ${JSON.stringify(id)},
  name: 'X',
  schema: gdd.object({ text: gdd.singleLine({ default: 'Hi' }) }),
});
`
      );
      writeFileSync(
        join(root, 'src', dir, 'graphic.ts'),
        'export default class extends HTMLElement {}\n'
      );
    };
    const builds = () =>
      build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        build: { write: false },
      }) as Promise<{ output: { fileName: string; source?: unknown }[] }>;

    it('builds under a safe name, and the manifest keeps the id', async () => {
      rmSync(join(root, 'src/card'), { recursive: true });
      graphic('odd', 'a:b?c');
      const { output } = await builds();
      const names = output.map((file) => file.fileName);
      expect(names).toContain('a_b_c.mjs');
      const manifest = output.find((f) => f.fileName === 'a_b_c.ograf.json');
      expect(JSON.parse(String(manifest?.source))).toMatchObject({
        id: 'a:b?c',
        main: 'a_b_c.mjs',
      });
    });

    it('refuses two graphics that would be built as one file', async () => {
      graphic('upper', 'Card');
      await expect(builds()).rejects.toThrow(
        'graphics "card" (src/card) and "Card" (src/upper) would both be built as Card.mjs'
      );
    });
  });

  describe('a schema keyword the checker ignores', () => {
    const ignored = `import { defineGraphic, gdd, Type } from '@taktful/schema';
export default defineGraphic({
  id: 'card',
  name: 'Card',
  schema: gdd.object({
    tags: Type.Array(Type.String(), { contains: { const: 'news' }, default: ['news'] }),
  }),
});
`;
    beforeEach(() => write('manifest.ts', ignored));
    const capture = () => {
      const warnings: string[] = [];
      const logger = createLogger('warn');
      // Vite colors its warnings where CI or FORCE_COLOR is set.
      logger.warn = (message) =>
        void warnings.push(stripVTControlCharacters(message));
      return { logger, warnings };
    };
    const expected = expect.stringMatching(
      /"card":.*the checker ignores schema\.properties\.tags\.contains: data they refuse is accepted on air/s
    );

    it('is a warning in a build, not a refusal', async () => {
      const { logger, warnings } = capture();
      await build({
        root,
        configFile: false,
        customLogger: logger,
        plugins: [taktful()],
        build: { write: false },
      });
      expect(warnings).toEqual([expected]);
    });

    it('is a warning when the dev server starts', async () => {
      const { logger, warnings } = capture();
      server = await createServer({
        root,
        configFile: false,
        customLogger: logger,
        plugins: [taktful()],
        server: { port: 0, strictPort: false },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      expect(warnings).toEqual([expected]);
    });

    it('is a warning in the harness, at the start and after an edit, newer each time', async () => {
      server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        server: { port: 0, strictPort: false },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      const sent: ProblemsEvent[] = [];
      const send = server.ws.send.bind(server.ws);
      server.ws.send = ((...args: Parameters<typeof send>) => {
        if (args[0] === PROBLEMS_EVENT) sent.push(args[1] as ProblemsEvent);
        return send(...args);
      }) as typeof send;
      await server.listen();
      const url = new URL(PROBLEMS_PATH, server.resolvedUrls!.local[0]!);
      const warning = [
        'the checker ignores schema.properties.tags.contains: data they refuse is accepted on air',
      ];
      let last = 0;
      const expectChecked = async (problems: unknown[], warnings: string[]) => {
        const snapshot = (await (await fetch(url)).json()) as ProblemsSnapshot;
        expect(snapshot.graphics).toEqual({ card: { problems, warnings } });
        // The one sent last, which has its revision.
        expect(snapshot.revision).toBeGreaterThan(last);
        if (last > 0) {
          expect(sent.at(-1)).toEqual({
            revision: snapshot.revision,
            id: 'card',
            name: 'Card',
            problems,
            warnings,
          });
        }
        last = snapshot.revision;
      };
      await expectChecked([], warning);

      // Beside a problem.
      write(
        'manifest.ts',
        ignored.replace('default:', 'minItems: 2, default:')
      );
      await expectChecked(
        [expect.stringMatching(/^the defaults do not match/)],
        warning
      );
      // Its manifest no longer imports: what it had said may not hold.
      write('manifest.ts', "throw new Error('no data');\n");
      await expectChecked([expect.stringContaining('no data')], []);
      write('manifest.ts', ignored);
      await expectChecked([], warning);
      write('manifest.ts', manifest('Hello'));
      await expectChecked([], []);
      const revisions = sent.map((event) => event.revision);
      expect(revisions).toEqual([...new Set(revisions)].sort((a, b) => a - b));
    });
  });

  describe('a manifest.ts shared from elsewhere', () => {
    /** Build, returning the code of every chunk and the warnings. */
    const built = async () => {
      const warnings: string[] = [];
      const logger = createLogger('warn');
      // Vite colors its warnings where CI or FORCE_COLOR is set.
      logger.warn = (message) =>
        void warnings.push(stripVTControlCharacters(message));
      const output = (await build({
        root,
        configFile: false,
        customLogger: logger,
        plugins: [taktful()],
        build: { write: false },
      })) as { output: { type: string; code?: string }[] };
      const code = output.output.map((file) => file.code ?? '').join('\n');
      return { code, warnings };
    };
    // A graphic whose code imports another project's manifest, as one
    // sharing a setup across projects would.
    beforeEach(() => {
      mkdirSync(join(root, 'other'));
      write(
        'graphic.ts',
        `import other from '../../other/manifest.ts';
export default class extends HTMLElement { other = other.id; }
`
      );
    });
    const other = (extra = '') =>
      writeFileSync(
        join(root, 'other/manifest.ts'),
        `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({
  id: 'other',
  name: 'Other',
  schema: gdd.object({ text: gdd.singleLine({ default: 'Hi' }) }),
});
${extra}`
      );

    it('is replaced by its descriptor as JSON, without TypeBox', async () => {
      other();
      const { code, warnings } = await built();
      expect(code).toContain('JSON.parse(');
      expect(code).toContain('"id":"other"');
      expect(code).not.toContain('~kind');
      expect(warnings).toEqual([]);
    });

    it('is kept, with a warning, when it exports more than the descriptor', async () => {
      other('export const extra = gdd.singleLine({});\n');
      const { code, warnings } = await built();
      expect(code).toContain('~kind');
      expect(warnings).toEqual([
        expect.stringMatching(
          /TypeBox is in chunks\/runtime\.[\w-]+\.mjs, imported through other\/manifest\.ts\./
        ),
      ]);
    });
  });

  describe('the warning when TypeBox reaches the output', () => {
    /** Build, returning the warnings. */
    const warned = async () => {
      const warnings: string[] = [];
      const logger = createLogger('warn');
      // Vite colors its warnings where CI or FORCE_COLOR is set.
      logger.warn = (message) =>
        void warnings.push(stripVTControlCharacters(message));
      await build({
        root,
        configFile: false,
        customLogger: logger,
        plugins: [taktful()],
        build: { write: false },
      });
      return warnings;
    };
    beforeEach(() => {
      fakePackage(
        'typebox',
        "export const t = () => 'FAKE_TYPEBOX' + globalThis.x;\n"
      );
    });

    it("names a project's own packages/schema", async () => {
      // A monorepo of graphics may have its own packages/schema.
      mkdirSync(join(root, 'packages/schema/src'), { recursive: true });
      writeFileSync(
        join(root, 'packages/schema/src/index.ts'),
        "import { t } from 'typebox';\nexport const schema = () => t();\n"
      );
      write(
        'graphic.ts',
        `import { schema } from '../../packages/schema/src/index.ts';
export default class extends HTMLElement { a = schema(); }
`
      );
      expect(await warned()).toEqual([
        expect.stringMatching(
          /TypeBox is in [\w./-]+\.mjs, imported through packages\/schema\/src\/index\.ts\./
        ),
      ]);
    });

    it('passes through a build of @taktful/schema outside node_modules', async () => {
      // As `pnpm link` would put it: node_modules/@taktful/schema a link
      // to a published build's folder elsewhere, which Vite resolves to.
      const linked = join(root, 'linked-schema');
      mkdirSync(join(linked, 'dist'), { recursive: true });
      writeFileSync(
        join(linked, 'package.json'),
        JSON.stringify({
          name: '@taktful/schema',
          type: 'module',
          exports: {
            '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          },
        })
      );
      writeFileSync(
        join(linked, 'dist/index.js'),
        "import { t } from 'typebox';\nexport const heavy = () => t();\n"
      );
      mkdirSync(join(root, 'node_modules/@taktful'), { recursive: true });
      symlinkSync(linked, join(root, 'node_modules/@taktful/schema'), 'dir');
      // The manifest takes the real schema helpers by their path, as the
      // fake build has none.
      write(
        'manifest.ts',
        manifest('Hello').replace(
          "'@taktful/schema'",
          JSON.stringify(join(packageDir, '../schema/src/index.ts'))
        )
      );
      write(
        'graphic.ts',
        `import { heavy } from '@taktful/schema';
export default class extends HTMLElement { a = heavy(); }
`
      );
      expect(await warned()).toEqual([
        expect.stringMatching(
          /TypeBox is in [\w./-]+\.mjs, imported through src\/card\/graphic\.ts\./
        ),
      ]);
    });

    it("names the graphic that imports taktful/schema, not taktful's module", async () => {
      // taktful's folder is outside node_modules here, as in the workspace
      // or under `pnpm link`.
      symlinkSync(
        join(packageDir, '..', 'taktful'),
        join(root, 'node_modules/taktful'),
        'dir'
      );
      write(
        'graphic.ts',
        `import { gdd } from 'taktful/schema';
export default class extends HTMLElement { a = gdd.singleLine({}); }
`
      );
      expect(await warned()).toEqual([
        expect.stringMatching(
          /TypeBox is in [\w./-]+\.mjs, imported through src\/card\/graphic\.ts\./
        ),
      ]);
    });
  });

  // Two copies of core break the controller's instanceof checks across a
  // graphic and its adapter; two of tempo break the adapter's TempoError
  // checks, and each copy is in the bundle.
  describe('the warning on two copies of core or tempo', () => {
    const warned = async () => {
      const warnings: string[] = [];
      const logger = createLogger('warn');
      // Vite colors its warnings where CI or FORCE_COLOR is set.
      logger.warn = (message) =>
        void warnings.push(stripVTControlCharacters(message));
      await build({
        root,
        configFile: false,
        customLogger: logger,
        plugins: [taktful()],
        build: { write: false },
      });
      return warnings;
    };
    const real = (name: string) =>
      `${normalizePath(realpathSync(join(packageDir, '..', name)))}/`;

    it('names both folders of core when an adapter has its own', async () => {
      // The project's core is the plugin's (packages/core); the adapter's is
      // another, nested in it.
      fakePackage('@taktful/gsap-adapter', 'export const a = 1;\n');
      const inAdapter = join(
        root,
        'node_modules/@taktful/gsap-adapter/node_modules/@taktful/core'
      );
      mkdirSync(inAdapter, { recursive: true });
      writeFileSync(
        join(inAdapter, 'package.json'),
        JSON.stringify({
          name: '@taktful/core',
          type: 'module',
          main: 'index.js',
        })
      );
      writeFileSync(join(inAdapter, 'index.js'), 'export const b = 2;\n');
      const nested = `${normalizePath(realpathSync(root))}/node_modules/@taktful/gsap-adapter/node_modules/@taktful/core/`;
      expect(await warned()).toEqual([
        `[plugin taktful] taktful: the build has 2 copies of @taktful/core, in ${real('core')}, ${nested}. ` +
          'A graphic and its adapter can each get a different one, and each is in the bundle; ' +
          'install taktful and the @taktful/* packages at one version.',
      ]);
    });

    it("names both folders of tempo when the project's differs from taktful's", async () => {
      mkdirSync(join(root, 'node_modules'));
      symlinkSync(
        join(packageDir, '..', 'taktful'),
        join(root, 'node_modules/taktful'),
        'dir'
      );
      fakePackage('@taktful/tempo', 'export const c = 3;\n');
      const own = `${normalizePath(realpathSync(root))}/node_modules/@taktful/tempo/`;
      expect(await warned()).toEqual([
        expect.stringContaining(
          `taktful: the build has 2 copies of @taktful/tempo, in ${own}, ${real('tempo')}. `
        ),
      ]);
    });
  });

  // The tempo adapter's split (docs/pages/tempo-graphics.html, "What loads
  // when"): a real-time core + tempo-adapter graphic loads the runtime and
  // tempo, and a non-real-time load imports the export walk (tempo-export)
  // and core's schedule and planner (runtime-export).
  // Only this project sees the adapter and tempo, linked into its
  // node_modules; core resolves from the plugin's own.
  describe("the tempo adapter's split", () => {
    type Chunk = {
      type: string;
      fileName: string;
      isEntry?: boolean;
      imports?: string[];
      dynamicImports?: string[];
      modules?: Record<string, unknown>;
    };
    const real = (name: string) =>
      `${normalizePath(realpathSync(join(packageDir, '..', name)))}/`;
    const adapter = real('tempo-adapter');
    const core = real('core');
    const exportOnly = tempoAdapterExportModules.map(
      (path) => `${adapter}${path}`
    );
    const coreExportOnly = coreExportModules.map((path) => `${core}${path}`);

    it("keeps the adapter's export walk out of what a graphic loads statically", async () => {
      mkdirSync(join(root, 'node_modules/@taktful'), { recursive: true });
      for (const name of ['tempo-adapter', 'tempo']) {
        symlinkSync(
          join(packageDir, '..', name),
          join(root, 'node_modules/@taktful', name),
          'dir'
        );
      }
      // As the starter's text-box was on core and the adapter.
      write(
        'graphic.ts',
        `import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';
export default tempoElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => timeline().to(box, { opacity: 1 }) };
  },
});
`
      );
      const { output } = (await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        build: { write: false },
      })) as { output: Chunk[] };
      const chunks = output.filter((f) => f.type === 'chunk');
      const chunk = (fileName: string) =>
        chunks.find((c) => c.fileName === fileName)!;
      const holds = (c: Chunk, path: string) =>
        Object.keys(c.modules ?? {}).some(
          (id) => normalizePath(id).split('?')[0] === path
        );
      const named = (name: string) => {
        const found = chunks.filter((c) => chunkName(c.fileName) === name);
        expect(found, name).toHaveLength(1);
        return found[0]!;
      };
      /** The entry and every chunk it imports statically. */
      const loaded = new Set<string>();
      const walk = (fileName: string) => {
        if (loaded.has(fileName)) return;
        loaded.add(fileName);
        for (const next of chunk(fileName).imports ?? []) walk(next);
      };
      walk('card.mjs');
      const tempoExport = named('tempo-export');
      const runtimeExport = named('runtime-export');
      const helper = named('rolldown-runtime');
      const tempo = named('tempo');
      const runtime = named('runtime');

      // Real time: the entry, the runtime and tempo, and none of them holds
      // the walk, the schedule or the planner.
      expect([...loaded].sort()).toEqual(
        ['card.mjs', runtime.fileName, tempo.fileName].sort()
      );
      for (const fileName of loaded) {
        for (const path of [...exportOnly, ...coreExportOnly]) {
          expect(holds(chunk(fileName), path), `${fileName}: ${path}`).toBe(
            false
          );
        }
      }
      // Non-real time imports tempo-export and runtime-export: the two
      // dynamic imports (tempo's adapter and core's controller). What
      // tempo-export imports statically is loaded already, but for
      // runtime-export and Rolldown's namespace helper, which both lazy
      // chunks use; runtime-export imports the runtime and the helper.
      expect(
        [...loaded]
          .flatMap((fileName) => chunk(fileName).dynamicImports ?? [])
          .sort()
      ).toEqual([runtimeExport.fileName, tempoExport.fileName].sort());
      expect(
        (tempoExport.imports ?? []).filter((next) => !loaded.has(next)).sort()
      ).toEqual([helper.fileName, runtimeExport.fileName].sort());
      expect(
        (runtimeExport.imports ?? []).filter((next) => !loaded.has(next))
      ).toEqual([helper.fileName]);
      for (const path of exportOnly) {
        expect(holds(tempoExport, path), path).toBe(true);
      }
      // The rest of the adapter is in tempo; core's schedule and planner
      // in runtime-export, the controller in the runtime. The planner's
      // entry, which the walk imports statesFrom through, re-exports only,
      // and Rolldown lists it in no chunk here; if in one, runtime-export.
      expect(holds(tempo, `${adapter}src/tempo.ts`)).toBe(true);
      expect(holds(tempo, `${adapter}src/common.ts`)).toBe(true);
      expect(holds(runtime, `${core}src/controller.ts`)).toBe(true);
      for (const path of ['schedule.ts', 'plan.ts']) {
        expect(holds(runtimeExport, `${core}src/${path}`), path).toBe(true);
      }
      for (const c of chunks) {
        if (c === runtimeExport) continue;
        expect(holds(c, `${core}src/plan-entry.ts`), c.fileName).toBe(false);
      }
    });
  });

  // Core's split: core's schedule and planner are in runtime-export, which only
  // a non-real-time load imports, for every engine. A GSAP and a Web Animations
  // graphic (no static-edge test covers a value import of @taktful/core/plan
  // from their adapters), a graphic that imports the planner in its own load(),
  // as text-box-by-hand does, and a tempo graphic, so the project has a
  // tempo-export chunk for the others not to reach.
  describe("core's split", () => {
    type Chunk = {
      type: string;
      fileName: string;
      imports?: string[];
      dynamicImports?: string[];
      modules?: Record<string, unknown>;
    };
    const core = `${normalizePath(realpathSync(join(packageDir, '..', 'core')))}/`;
    const coreExportOnly = coreExportModules.map((path) => `${core}${path}`);

    it('keeps the schedule and the planner out of what each graphic loads statically', async () => {
      mkdirSync(join(root, 'node_modules/@taktful'), { recursive: true });
      for (const name of ['tempo-adapter', 'tempo']) {
        symlinkSync(
          join(packageDir, '..', name),
          join(root, 'node_modules/@taktful', name),
          'dir'
        );
      }
      write(
        'graphic.ts',
        `import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';
export default tempoElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => timeline().to(box, { opacity: 1 }) };
  },
});
`
      );
      const graphic = (id: string, code: string) => {
        mkdirSync(join(root, `src/${id}`));
        writeFileSync(
          join(root, `src/${id}/manifest.ts`),
          manifest('Hello').replace("id: 'card'", `id: '${id}'`)
        );
        writeFileSync(join(root, `src/${id}/graphic.ts`), code);
      };
      graphic(
        'waapi',
        `import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';
export default waapiElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => box.animate({ opacity: [0, 1] }, 500) };
  },
});
`
      );
      graphic(
        'gsap',
        `import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';
export default gsapElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => gsap.timeline().to(box, { opacity: 1 }) };
  },
});
`
      );
      // As text-box-by-hand is: the planner imported in its non-real-time
      // load.
      graphic(
        'byhand',
        `import { attachStage } from '@taktful/core';
export default class extends HTMLElement {
  stage = attachStage(this, { width: 1920, height: 1080 }, '');
  async load() {
    const { planSchedule } = await import('@taktful/core/plan');
    return planSchedule;
  }
}
`
      );
      const { output } = (await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [taktful()],
        build: { write: false },
      })) as { output: Chunk[] };
      const chunks = output.filter((f) => f.type === 'chunk');
      const chunk = (fileName: string) =>
        chunks.find((c) => c.fileName === fileName)!;
      const holds = (c: Chunk, path: string) =>
        Object.keys(c.modules ?? {}).some(
          (id) => normalizePath(id).split('?')[0] === path
        );
      const named = (name: string) => {
        const found = chunks.filter((c) => chunkName(c.fileName) === name);
        expect(found, name).toHaveLength(1);
        return found[0]!;
      };
      /** `from` and every chunk they import statically. */
      const closure = (...from: string[]) => {
        const seen = new Set<string>();
        const walk = (fileName: string) => {
          if (seen.has(fileName)) return;
          seen.add(fileName);
          for (const next of chunk(fileName).imports ?? []) walk(next);
        };
        for (const fileName of from) walk(fileName);
        return seen;
      };
      const runtimeExport = named('runtime-export');
      const tempoExport = named('tempo-export');
      for (const path of coreExportOnly) {
        expect(holds(runtimeExport, path), path).toBe(true);
      }
      for (const entry of ['card.mjs', 'waapi.mjs', 'gsap.mjs', 'byhand.mjs']) {
        // Real time: no chunk it loads holds the schedule, the planner or
        // the planner's entry.
        const loaded = closure(entry);
        for (const fileName of loaded) {
          for (const path of coreExportOnly) {
            expect(holds(chunk(fileName), path), `${fileName}: ${path}`).toBe(
              false
            );
          }
        }
        // Reached only through a dynamic import.
        const dynamic = [...loaded].flatMap(
          (fileName) => chunk(fileName).dynamicImports ?? []
        );
        expect(dynamic, entry).toContain(runtimeExport.fileName);
        if (entry === 'card.mjs') continue;
        // Non-real time: what its dynamic imports load does not reach
        // tempo-export (nor, so, tempo's walk and tempo).
        expect([...closure(...dynamic)], entry).not.toContain(
          tempoExport.fileName
        );
      }
    });
  });
});

// The front package's split (docs/pages/packages.html, "Keeping the split"): a
// graphic on `taktful` loads the chunks it loads on the scoped packages, of the
// same size. The projects are made outside the workspace, where nothing but
// what each links into its node_modules resolves (a project in vite/ resolves
// core and schema from the plugin's own node_modules, and would never look for
// them through taktful). A depends only on taktful, so core, schema, the tempo
// adapter and tempo are found through it; B on the scoped packages. C, on
// taktful too, holds a graphic that keeps the whole main entry, in a build of
// its own: in A it would change how the others' modules are chunked.
describe("the front package's split", () => {
  type Project = 'A' | 'B' | 'C';
  type Chunk = {
    type: string;
    fileName: string;
    isEntry?: boolean;
    code?: string;
    imports?: string[];
    dynamicImports?: string[];
    modules?: Record<string, unknown>;
  };
  let dir: string;
  const output: Record<Project, Chunk[]> = { A: [], B: [], C: [] };
  const front = `${normalizePath(realpathSync(join(packageDir, '..', 'taktful')))}/`;

  /** Per graphic, its code on taktful (A) and on the scoped packages (B). */
  const graphics: Record<string, Record<'A' | 'B', string>> = {
    tempo: {
      A: `import { tempoElement, timeline } from 'taktful';`,
      B: `import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';`,
    },
    element: {
      A: `import { ografElement, preloadImage } from 'taktful';`,
      B: `import { ografElement, preloadImage } from '@taktful/core';`,
    },
    byhand: {
      A: `import { attachStage } from 'taktful';`,
      B: `import { attachStage } from '@taktful/core';`,
    },
    split: {
      A: `import { tempoElement, timeline } from 'taktful';`,
      B: `import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';`,
    },
  };
  const bodies: Record<string, (plan: string, split: string) => string> = {
    tempo: () => `import descriptor from './manifest.ts';
export default tempoElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => timeline().to(box, { opacity: 1 }) };
  },
});
`,
    element: () => `import descriptor from './manifest.ts';
export default ografElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    void preloadImage(new URL('./logo.png', import.meta.url).href);
    return {};
  },
});
`,
    byhand: (plan) => `export default class extends HTMLElement {
  stage = attachStage(this, { width: 1920, height: 1080 }, '');
  async load() {
    const { planSchedule } = await import('${plan}');
    return planSchedule;
  }
}
`,
    split: (_plan, split) => `import descriptor from './manifest.ts';
export default tempoElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return {
      async render() {
        const { split } = await import('${split}');
        split(box);
      },
      take: () => timeline().to(box, { opacity: 1 }),
    };
  },
});
`,
  };
  /**
   * C's graphic: the whole main entry, kept by passing the namespace on, so
   * a value re-export of the planner (or of anything else only non-real
   * time loads) is in real time, where named imports would leave it out.
   */
  const whole = `import * as T from 'taktful';
import descriptor from './manifest.ts';
(globalThis as Record<string, unknown>).taktful = T;
export default T.tempoElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    graphic.stage.append(box);
    return { take: () => T.timeline().to(box, { opacity: 1 }) };
  },
});
`;
  const links: Record<Project, string[]> = {
    A: ['taktful'],
    C: ['taktful'],
    B: [
      '@taktful/core',
      '@taktful/schema',
      '@taktful/tempo',
      '@taktful/tempo-adapter',
    ],
  };

  /**
   * A project of the four graphics, on taktful (A) or the scoped packages
   * (B), or of the whole main entry's (C).
   */
  const project = (name: Project) => {
    const root = join(dir, name);
    mkdirSync(join(root, 'node_modules/@taktful'), { recursive: true });
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: `front-split-${name}`,
        private: true,
        type: 'module',
        dependencies: Object.fromEntries(
          links[name].map((pkg) => [pkg, 'workspace:*'])
        ),
      })
    );
    for (const pkg of links[name]) {
      symlinkSync(
        join(packageDir, '..', pkg.replace('@taktful/', '')),
        join(root, 'node_modules', pkg),
        'dir'
      );
    }
    const scoped = name === 'B';
    const schema = scoped ? '@taktful/schema' : 'taktful/schema';
    const plan = scoped ? '@taktful/core/plan' : 'taktful/plan';
    const split = scoped ? '@taktful/tempo/split' : 'taktful/split';
    const code: Record<string, string> =
      name === 'C'
        ? { whole }
        : Object.fromEntries(
            Object.entries(graphics).map(([id, imports]) => [
              id,
              `${imports[name]}\n${bodies[id]!(plan, split)}`,
            ])
          );
    for (const [id, text] of Object.entries(code)) {
      mkdirSync(join(root, 'src', id), { recursive: true });
      writeFileSync(
        join(root, 'src', id, 'manifest.ts'),
        `import { defineGraphic, gdd } from '${schema}';
export default defineGraphic({
  id: '${id}',
  name: '${id}',
  schema: gdd.object({ title: gdd.singleLine({ default: 'Hello' }) }),
});
`
      );
      writeFileSync(join(root, 'src', id, 'graphic.ts'), text);
    }
    return root;
  };

  beforeAll(async () => {
    // A realpath: Vite's ids are, and on macOS os.tmpdir() is a link.
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'taktful-front-split-')));
    for (const name of ['A', 'B', 'C'] as const) {
      const root = project(name);
      output[name] = (
        (await build({
          root,
          configFile: false,
          logLevel: 'silent',
          plugins: [taktful()],
          build: { write: false },
        })) as { output: Chunk[] }
      ).output.filter((f) => f.type === 'chunk');
    }
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('a project with only taktful cannot resolve core, schema, tempo or the adapter itself', async () => {
    // With Vite's resolver, as the build and findOwnModules resolve: Node's
    // require would follow the NODE_PATH pnpm's launcher sets, which holds
    // every workspace package.
    const root = join(dir, 'A');
    const graphic = join(root, 'src/tempo/graphic.ts');
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
    });
    try {
      const resolve = async (id: string) =>
        (
          await server.environments.client.pluginContainer.resolveId(
            id,
            graphic
          )
        )?.id;
      const resolved: string[] = [];
      for (const id of [
        '@taktful/core',
        '@taktful/schema',
        '@taktful/tempo',
        '@taktful/tempo-adapter',
        '@taktful/html',
      ]) {
        const found = await resolve(id);
        if (found) resolved.push(`${id} → ${found} (from ${graphic})`);
      }
      expect(resolved, 'the project sees a scoped package').toEqual([]);
      expect(await resolve('taktful')).toBe(`${front}src/index.ts`);
    } finally {
      await server.close();
    }
  });

  /** Per graphic in `name`'s build, what it loads, by chunk name and bytes. */
  const loads = (name: Project, id: string) => {
    const chunks = output[name];
    const chunk = (fileName: string) =>
      chunks.find((c) => c.fileName === fileName)!;
    const closure = (from: string[]) => {
      const seen = new Set<string>();
      const walk = (fileName: string) => {
        if (seen.has(fileName)) return;
        seen.add(fileName);
        for (const next of chunk(fileName).imports ?? []) walk(next);
      };
      for (const fileName of from) walk(fileName);
      return seen;
    };
    const statics = closure([`${id}.mjs`]);
    const adds = [
      ...closure([...statics].flatMap((f) => chunk(f).dynamicImports ?? [])),
    ].filter((f) => !statics.has(f));
    const label = (fileName: string) =>
      chunk(fileName).isEntry ? fileName : chunkName(fileName);
    const bytes = (files: Iterable<string>) =>
      [...files].reduce(
        (sum, f) =>
          sum +
          Buffer.byteLength(
            (chunk(f).code ?? '').replace(/\n\/\/# sourceMappingURL=.*$/, '')
          ),
        0
      );
    return {
      statics: [...statics].map(label).sort(),
      adds: adds.map(label).sort(),
      staticBytes: bytes(statics),
      addedBytes: bytes(adds),
    };
  };

  it.each(Object.keys(graphics))(
    'a graphic on taktful loads what it loads on the scoped packages: %s',
    (id) => {
      const a = loads('A', id);
      const b = loads('B', id);
      expect(a.statics, 'chunks loaded statically').toEqual(b.statics);
      expect(a.adds, 'chunks its dynamic imports add').toEqual(b.adds);
      expect(
        Math.abs(a.staticBytes - b.staticBytes),
        `static bytes ${a.staticBytes} against ${b.staticBytes}`
      ).toBeLessThanOrEqual(64);
      expect(
        Math.abs(a.addedBytes - b.addedBytes),
        `dynamic bytes ${a.addedBytes} against ${b.addedBytes}`
      ).toBeLessThanOrEqual(64);
      if (id === 'element') {
        // taktful's sideEffects: false, in a build.
        expect(a.statics).not.toContain('tempo');
      }
    }
  );

  it('the whole main entry holds nothing only a non-real-time load imports', () => {
    const c = loads('C', 'whole');
    expect(c.statics, 'chunks loaded statically').toEqual([
      'rolldown-runtime',
      'runtime',
      'tempo',
      'whole.mjs',
    ]);
    expect(c.adds, 'chunks its dynamic imports add').toEqual([
      'runtime-export',
      'tempo-export',
    ]);
  });

  it("keeps taktful's modules in the groups of what they re-export", () => {
    const holders = (path: string) =>
      output.A.filter((c) =>
        Object.keys(c.modules ?? {}).some(
          (m) => normalizePath(m).split('?')[0] === `${front}${path}`
        )
      ).map((c) => chunkName(c.fileName));
    for (const holder of holders('src/plan.ts')) {
      expect(holder).toBe('runtime-export');
    }
    for (const holder of holders('src/split.ts')) {
      expect(holder).toBe('tempo');
    }
    const others = output.A.flatMap((c) =>
      Object.keys(c.modules ?? {})
        .map((m) => normalizePath(m).split('?')[0]!)
        .filter(
          (m) =>
            m.startsWith(front) &&
            m !== `${front}src/plan.ts` &&
            m !== `${front}src/split.ts`
        )
        .map((m) => `${c.fileName}: ${m}`)
    );
    expect(others).toEqual([]);
    const names = output.A.map((c) => chunkName(c.fileName));
    for (const name of ['plan', 'split', 'src', 'taktful']) {
      expect(names).not.toContain(name);
    }
  });
});
