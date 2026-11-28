import { devices, type PlaywrightTestConfig } from '@playwright/test';

type WebServer = Exclude<
  PlaywrightTestConfig['webServer'],
  readonly unknown[] | undefined
>;

/**
 * The key in the config's `metadata` that holds `root`, for the helpers
 * that resolve a file in the project (`ografThumbnail()`'s default file).
 */
export const ROOT_METADATA = 'taktfulRoot';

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
   */
  root?: string;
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
