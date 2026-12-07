import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as util from 'node:util';
import type { PlaywrightTestConfig } from '@playwright/test';

type WebServer = Exclude<
  PlaywrightTestConfig['webServer'],
  readonly unknown[] | undefined
>;

/**
 * The key in the config's `metadata` that holds `root`, for the helpers
 * that resolve a file in the project (`ografThumbnail()`'s default file).
 */
export const ROOT_METADATA = 'taktfulRoot';

/**
 * Where `playwrightConfig()` notes, in each process that loads the config,
 * the Vite root of every call: the absolute `root`, or `''` for a call
 * without one. Global, as the config and the specs may load two copies of
 * this module.
 */
const ROOTS = Symbol.for('taktful.playwrightConfig.roots');

/**
 * The folder of the file that called `playwrightConfig()`, the config file,
 * or `undefined` when the call doesn't come from a file. From
 * `util.getCallSites()` (Node 22.12 and later), read when called so that
 * importing this module works on Node 20 too; where Node has none, from
 * the call's frame in `new Error().stack`, which gives the same file
 * unless `Error.stackTraceLimit` is under 3 or `Error.prepareStackTrace`
 * changes the stack's form (then the root resolves against the working
 * directory).
 */
function callerDir(): string | undefined {
  const sites = (
    util as {
      getCallSites?: (frames: number) => { scriptName: string }[];
    }
  ).getCallSites;
  // This function, playwrightConfig(), its caller.
  const file = sites
    ? (sites(3)[2]?.scriptName ?? '')
    : stackFile(new Error().stack ?? '', 2);
  if (file.startsWith('file:')) return dirname(fileURLToPath(file));
  return isAbsolute(file) ? dirname(file) : undefined;
}

/**
 * The file of frame `n` (0 the first) in a V8 stack, `at f (file:1:2)` or
 * `at file:1:2`; `''` when there is no such frame. The file is a `file:`
 * URL or an absolute path, which may hold a `(` itself (a folder such as
 * `x (copy)`): it is taken from the first `(`, or the start, followed by
 * one, up to the line and column at the end.
 */
function stackFile(stack: string, n: number): string {
  const line = stack.split('\n').filter((l) => /^\s+at /.test(l))[n] ?? '';
  const at = line.replace(/^\s+at /, '');
  return (
    /(?:^|\()((?:file:|\/|[A-Za-z]:[\\/]).*?):\d+:\d+\)?$/.exec(at)?.[1] ?? ''
  );
}

/**
 * The Vite root that `playwrightConfig({ root })` gave in this process, for
 * the default `outDir` of `mount()`, `readManifest()` and
 * `ografConformance()`: absolute, resolved against the folder of the file
 * that called it. `undefined` when no call gave a root, or when calls gave
 * different roots or one gave none: the default then stays `dist` in the
 * working directory.
 */
export function configuredRoot(): string | undefined {
  const roots = (globalThis as { [ROOTS]?: Set<string> })[ROOTS];
  if (roots?.size !== 1) return undefined;
  const [root] = roots;
  return root || undefined;
}

/** A Playwright config with its one web server, to combine with others. */
export type TaktfulPlaywrightConfig = PlaywrightTestConfig & {
  webServer: WebServer;
};

export interface PlaywrightConfigOptions {
  /**
   * The port of the server the tests run against, moved by
   * `TAKTFUL_PORT_OFFSET` when it is set.
   */
  port: number;
  /**
   * Serve the project with `vite`, the dev harness, instead of
   * `vite preview`, the built folder. The dev server optimizes dependencies
   * afresh at every start (`--force`): with the cache of an earlier run,
   * Vite can find a dependency only once a page imports it, and reloads
   * every open page in the middle of its test when optimizing it changes
   * what it had served.
   */
  harness?: boolean;
  /**
   * The Vite project, relative to the config file: the server runs in it,
   * and `ografThumbnail()` writes its default file there. Kept in the
   * config's `metadata` as `taktfulRoot`: a config that sets `metadata`
   * keeps that key. Default: the config file's folder.
   *
   * With it, the default `outDir` of `mount()`, `readManifest()` and
   * `ografConformance()` is `dist` in this folder, wherever the tests run
   * from (without it, `dist` in the working directory). For that, the
   * config notes the root in each process that loads it, resolved against
   * the folder of the file that calls `playwrightConfig()`: call it in the
   * config file. Calls with different roots (or one without) leave the
   * default in the working directory. So `root: '.'` and no `root` give
   * different defaults: `dist` beside the config file, and `dist` in the
   * working directory.
   */
  root?: string;
}

/** The `playwright` package `file` is in, if any. */
const playwrightRoot = (file: string) =>
  /^(.*[\\/]node_modules[\\/]playwright)[\\/]/.exec(file)?.[1];

/**
 * The `playwright` package the process runs from: the one its main module
 * is in, or the one `@playwright/test/cli.js` requires its
 * `lib/program.js` from.
 */
function runningRoot(main: string | undefined): string | undefined {
  if (main === undefined) return undefined;
  const root = playwrightRoot(main);
  if (root !== undefined) return root;
  if (!/[\\/]node_modules[\\/]@playwright[\\/]test[\\/]cli\.js$/.test(main)) {
    return undefined;
  }
  try {
    return playwrightRoot(
      createRequire(main).resolve('playwright/lib/program')
    );
  } catch {
    return undefined;
  }
}

/**
 * `@playwright/test` as the running Playwright has loaded it, or as the
 * project resolves it, which is the copy its config imports, or this
 * package's copy when the project has none.
 * - A project linked to a taktful checkout has its own copy, and this
 *   package would resolve the checkout's: Playwright refuses to be loaded
 *   twice. Installed from npm, both resolve one copy.
 * - `playwright test` runs from its `playwright` package (the one that
 *   refuses a second load), whose `test.js` is `@playwright/test`,
 *   re-exported. The process's main module is in that package (its
 *   `cli.js`, or a worker's or loader's entry), or is
 *   `@playwright/test/cli.js`, whose `playwright` is resolved from it as
 *   that file resolves it. That copy is taken even when another is in the
 *   require cache: a file of another copy loaded earlier says nothing of
 *   which one runs.
 * - When the main module doesn't tell, a copy whose `lib/program.js` is in
 *   the require cache, else one whose `test.js` is: the config imported
 *   it (an ESM import caches only that file).
 * - Otherwise the project is taken from the working directory, where
 *   `playwright test` runs, not from the config file's folder: nothing
 *   tells the config its own file while Playwright loads it. With
 *   `-c <project>/playwright.config.ts` from another folder, that resolves
 *   another copy, which only the cases above avoid.
 * - Loaded when `playwrightConfig()` is called, not at the top:
 *   `taktful/testing` re-exports it, and a spec that only mounts graphics
 *   loads none.
 */
function loadPlaywright(): typeof import('@playwright/test') {
  const own = createRequire(import.meta.url);
  const roots: string[] = [];
  for (const file of Object.keys(own.cache)) {
    const root = playwrightRoot(file);
    if (root !== undefined && !roots.includes(root)) roots.push(root);
  }
  const loaded =
    runningRoot(own.main?.filename) ??
    roots.find((root) =>
      Object.hasOwn(own.cache, join(root, 'lib', 'program.js'))
    ) ??
    roots.find((root) => Object.hasOwn(own.cache, join(root, 'test.js')));
  if (loaded !== undefined) return own(join(loaded, 'test.js'));
  const project = createRequire(join(process.cwd(), 'package.json'));
  let file: string;
  try {
    file = project.resolve('@playwright/test');
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'MODULE_NOT_FOUND') throw error;
    return own('@playwright/test');
  }
  return project(file);
}

/**
 * The Playwright config for tests of a taktful project: Chromium at the
 * 1920x1080 of a broadcast stage, a project named `chromium` (snapshot file
 * names include it), and one server on `port`, started for the run and
 * never reused: with fixed ports, a server already there may belong to
 * another checkout. Pass it through `defineConfig()` to change anything.
 * `TAKTFUL_PORT_OFFSET=100` in the environment moves every port by 100,
 * so a second checkout can run its tests at the same time.
 *
 *   export default defineConfig(playwrightConfig({ port: 4411 }));
 */
export function playwrightConfig({
  port,
  harness = false,
  root,
}: PlaywrightConfigOptions): TaktfulPlaywrightConfig {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`playwrightConfig: port ${port} is not a port number`);
  }
  const offset = process.env.TAKTFUL_PORT_OFFSET?.trim() || '0';
  if (!/^-?\d+$/.test(offset)) {
    throw new Error(
      `playwrightConfig: TAKTFUL_PORT_OFFSET=${offset} is not a whole number`
    );
  }
  const given = port;
  port += Number(offset);
  if (port < 1 || port > 65535) {
    throw new Error(
      `playwrightConfig: port ${given} moved by TAKTFUL_PORT_OFFSET=${offset} is ${port}, not a port number`
    );
  }
  const { devices } = loadPlaywright();
  const store = globalThis as { [ROOTS]?: Set<string> };
  (store[ROOTS] ??= new Set()).add(
    root === undefined ? '' : resolve(callerDir() ?? process.cwd(), root)
  );
  const url = `http://localhost:${port}`;
  const serve = harness ? 'vite' : 'vite preview';
  // The harness's dependencies optimized afresh, never from an earlier
  // run's cache (see `harness`).
  const force = harness ? ' --force' : '';
  return {
    testDir: 'tests',
    fullyParallel: true,
    reporter: process.env.CI ? 'github' : 'list',
    metadata: { [ROOT_METADATA]: root ?? '.' },
    use: { ...devices['Desktop Chrome'], baseURL: url },
    projects: [
      { name: 'chromium', use: { viewport: { width: 1920, height: 1080 } } },
    ],
    webServer: {
      // The project as the working directory, not an argument: a path with
      // a space would split in the shell.
      command: `${serve} --port ${port} --strictPort${force}`,
      ...(root !== undefined && { cwd: root }),
      url,
      reuseExistingServer: false,
    },
  };
}
