import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playwrightConfig } from '../src/playwright-config.ts';

// Issue 1, item 21: a project linked to a taktful checkout has its own
// @playwright/test, and Playwright refuses to be loaded twice. The
// entries load none until playwrightConfig() is called. Checked in a
// process of its own, by the mark Playwright leaves when it is loaded.
describe('loading Playwright', () => {
  const loads = (code: string) =>
    execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: fileURLToPath(new URL('../../taktful/', import.meta.url)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const loaded = 'console.log(Boolean(process.__pw_initiator__))';

  it('taktful/testing, /conformance and /soak load none at import', () => {
    for (const entry of ['testing', 'conformance', 'soak']) {
      expect(loads(`await import('./src/${entry}.ts'); ${loaded}`), entry).toBe(
        'false'
      );
    }
  });

  it('playwrightConfig() loads it when called', () => {
    expect(
      loads(
        `const { playwrightConfig } = await import('./src/testing.ts');
const config = playwrightConfig({ port: 4411 });
${loaded}; console.log(config.use.defaultBrowserType)`
      )
    ).toBe('true\nchromium');
  });

  /**
   * A project with its own copies of @playwright/test and playwright (the
   * package that refuses a second load), `taktful` linked to this checkout,
   * a config that calls playwrightConfig() and one spec. `run` calls the
   * project's Playwright CLI in `cwd`.
   */
  const linkedProject = (config: string) => {
    const project = mkdtempSync(join(tmpdir(), 'taktful-linked-'));
    const require = createRequire(import.meta.url);
    const test = dirname(require.resolve('@playwright/test/package.json'));
    const fromTest = createRequire(join(test, 'package.json'));
    const playwright = dirname(fromTest.resolve('playwright/package.json'));
    const core = dirname(
      createRequire(join(playwright, 'package.json')).resolve(
        'playwright-core/package.json'
      )
    );
    const modules = join(project, 'node_modules');
    mkdirSync(join(modules, '@playwright'), { recursive: true });
    // Copies, not links: a link resolves to the checkout's files.
    cpSync(test, join(modules, '@playwright/test'), { recursive: true });
    cpSync(playwright, join(modules, 'playwright'), { recursive: true });
    symlinkSync(core, join(modules, 'playwright-core'), 'dir');
    symlinkSync(
      fileURLToPath(new URL('../../taktful/', import.meta.url)),
      join(modules, 'taktful'),
      'dir'
    );
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({ name: 'linked', private: true, type: 'module' })
    );
    writeFileSync(join(project, 'playwright.config.ts'), config);
    mkdirSync(join(project, 'tests'));
    writeFileSync(
      join(project, 'tests/linked.spec.ts'),
      `import { expect, test } from '@playwright/test';
import { mount } from 'taktful/testing';
test('linked', () => expect(typeof mount).toBe('function'));
`
    );
    const cli = (node: string[], cwd: string, args: string[]) =>
      execFileSync(
        process.execPath,
        [
          ...node,
          join(modules, '@playwright/test/cli.js'),
          'test',
          '--list',
          ...args,
        ],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    const run = (cwd: string, ...args: string[]) => cli([], cwd, args);
    const preloading = (file: string, cwd: string, ...args: string[]) =>
      cli(['-r', file], cwd, args);
    const remove = () => rmSync(project, { recursive: true, force: true });
    return { project, run, preloading, checkoutCopy: playwright, remove };
  };
  const importing = `import { defineConfig } from '@playwright/test';
import { playwrightConfig } from 'taktful/testing';
export default defineConfig(playwrightConfig({ port: 4411 }));
`;
  const notImporting = `import { playwrightConfig } from 'taktful/testing';
export default playwrightConfig({ port: 4411 });
`;

  // Issue 1, item 21, round 1 of its review: playwrightConfig() takes the
  // project's @playwright/test, the copy its config imports, not the
  // checkout's.
  it('takes the copy of a project linked to the checkout, which lists its tests', () => {
    const linked = linkedProject(importing);
    try {
      const listed = linked.run(linked.project);
      expect(listed).toContain('linked.spec.ts:3:1 › linked');
      expect(listed).toContain('Total: 1 test in 1 file');
    } finally {
      linked.remove();
    }
  }, 60_000);

  // Issue 1, item 65: run with -c from a folder that resolves the
  // checkout's @playwright/test, playwrightConfig() takes the copy
  // Playwright has loaded, with a config that imports @playwright/test and
  // with one that doesn't, rather than a second copy, which Playwright
  // refuses ("Requiring @playwright/test second time").
  it.each([
    ['imports @playwright/test', importing],
    ["doesn't import @playwright/test", notImporting],
  ])(
    'takes the loaded copy with -c from another folder, for a config that %s',
    (_, config) => {
      const linked = linkedProject(config);
      try {
        const checkout = fileURLToPath(
          new URL('../../taktful/', import.meta.url)
        );
        const listed = linked.run(
          checkout,
          '-c',
          join(linked.project, 'playwright.config.ts')
        );
        expect(listed).toContain('linked.spec.ts:3:1 › linked');
        expect(listed).toContain('Total: 1 test in 1 file');
      } finally {
        linked.remove();
      }
    },
    60_000
  );

  // Issue 1, item 65, round 1 of its review: another copy's file loaded
  // before Playwright starts (here the checkout's playwright/index.js) is
  // first in the require cache; the copy that runs is taken all the same.
  it('takes the running copy over one loaded earlier, for a config that does not import @playwright/test', () => {
    const linked = linkedProject(notImporting);
    try {
      const listed = linked.preloading(
        join(linked.checkoutCopy, 'index.js'),
        linked.project
      );
      expect(listed).toContain('linked.spec.ts:3:1 › linked');
      expect(listed).toContain('Total: 1 test in 1 file');
    } finally {
      linked.remove();
    }
  }, 60_000);

  // Issue 1, item 65: which copy is taken, faked: `playwright` packages
  // whose test.js says which it is, loaded before the call, in a folder
  // that resolves this checkout's @playwright/test. The main module's
  // package comes first (or the one @playwright/test's cli.js resolves),
  // then one whose lib/program.js is loaded, then one whose test.js is,
  // whatever else was loaded earlier.
  it('takes the running playwright package before any other in the require cache', () => {
    const dir = mkdtempSync(join(tmpdir(), 'taktful-cached-'));
    try {
      const testing = new URL('../src/testing.ts', import.meta.url).href;
      const report = `const { playwrightConfig } = await import(${JSON.stringify(testing)});
console.log(playwrightConfig({ port: 4411 }).use.copy)`;
      const fake = (name: string) => {
        const root = join(dir, name, 'node_modules/playwright');
        mkdirSync(join(root, 'lib'), { recursive: true });
        for (const file of ['index.js', 'lib/program.js']) {
          writeFileSync(join(root, file), '');
        }
        writeFileSync(
          join(root, 'test.js'),
          `module.exports = { devices: { 'Desktop Chrome': { copy: ${JSON.stringify(name)} } } };`
        );
        // A main module in the package, as its cli.js or a worker's entry,
        // and @playwright/test's cli.js beside it, which requires it.
        const main = `import(${JSON.stringify(`data:text/javascript,${encodeURIComponent(report)}`)});`;
        writeFileSync(join(root, 'cli.js'), main);
        const test = join(dir, name, 'node_modules/@playwright/test');
        mkdirSync(test, { recursive: true });
        writeFileSync(join(test, 'cli.js'), main);
        return root;
      };
      const run = (...args: string[]) =>
        execFileSync(process.execPath, args, {
          cwd: fileURLToPath(new URL('../../taktful/', import.meta.url)),
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      const a = fake('a');
      const b = fake('b');
      const copy = (...files: string[]) =>
        loads(
          `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const file of ${JSON.stringify(files)}) require(file);
${report}`
        );
      expect(copy(join(a, 'lib/program.js'))).toBe('a');
      expect(copy(join(a, 'index.js'), join(b, 'lib/program.js'))).toBe('b');
      expect(copy(join(a, 'test.js'), join(b, 'lib/program.js'))).toBe('b');
      // Neither a main module nor lib/program.js tells.
      expect(copy(join(a, 'index.js'), join(b, 'test.js'))).toBe('b');
      expect(copy(join(a, 'index.js'))).toBe('undefined');
      // The main module's package, over b's files loaded first.
      expect(
        run(
          '-r',
          join(b, 'lib/program.js'),
          '-r',
          join(b, 'test.js'),
          join(a, 'cli.js')
        )
      ).toBe('a');
      // @playwright/test's cli.js as the main module: the playwright it
      // resolves, over another copy's lib/program.js loaded first.
      expect(
        run(
          '-r',
          join(b, 'lib/program.js'),
          '-r',
          join(a, 'lib/program.js'),
          join(dir, 'a/node_modules/@playwright/test/cli.js')
        )
      ).toBe('a');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to this package's copy for a project without one", () => {
    const project = mkdtempSync(join(tmpdir(), 'taktful-bare-'));
    try {
      const testing = new URL('../src/testing.ts', import.meta.url).href;
      expect(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `const { playwrightConfig } = await import(${JSON.stringify(testing)});
console.log(playwrightConfig({ port: 4411 }).use.defaultBrowserType)`,
          ],
          {
            cwd: project,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            // pnpm's .bin shim sets NODE_PATH to the workspace's modules,
            // which would resolve @playwright/test from the bare project.
            env: { ...process.env, NODE_PATH: '' },
          }
        ).trim()
      ).toBe('chromium');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('playwrightConfig', () => {
  it('serves the built folder on the port, never reusing a server', () => {
    const config = playwrightConfig({ port: 4411 });
    expect(config.webServer).toEqual({
      command: 'vite preview --port 4411 --strictPort',
      url: 'http://localhost:4411',
      reuseExistingServer: false,
    });
    expect(config.use?.baseURL).toBe('http://localhost:4411');
    // Snapshot file names include the project name.
    expect(config.projects?.map((p) => p.name)).toEqual(['chromium']);
    expect(config.projects?.[0]?.use?.viewport).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(config.testDir).toBe('tests');
  });

  it('serves the dev harness instead, and a project in another folder', () => {
    const { webServer } = playwrightConfig({
      port: 4461,
      harness: true,
      root: 'e2e/my fixture',
    });
    // The folder is the working directory, so a space cannot split it.
    // Dependencies optimized afresh (--force): a stale cache makes Vite
    // reload the page in the middle of a test.
    expect(webServer.command).toBe('vite --port 4461 --strictPort --force');
    expect(webServer.cwd).toBe('e2e/my fixture');
  });

  it("keeps the project's folder in metadata, for ografThumbnail's default file (issue 1, item 13)", () => {
    expect(
      playwrightConfig({ port: 4462, root: 'e2e/fixture' }).metadata
    ).toEqual({ taktfulRoot: 'e2e/fixture' });
    expect(playwrightConfig({ port: 4411 }).metadata).toEqual({
      taktfulRoot: '.',
    });
  });

  it.each([0, 70000, 44.1, Number.NaN])('refuses port %s', (port) => {
    expect(() => playwrightConfig({ port })).toThrow('is not a port number');
  });

  describe('TAKTFUL_PORT_OFFSET', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('moves the port, for a second checkout', () => {
      vi.stubEnv('TAKTFUL_PORT_OFFSET', '100');
      const config = playwrightConfig({ port: 4411 });
      expect(config.webServer.command).toBe(
        'vite preview --port 4511 --strictPort'
      );
      expect(config.webServer.url).toBe('http://localhost:4511');
      expect(config.use?.baseURL).toBe('http://localhost:4511');
    });

    it('is 0 when empty', () => {
      vi.stubEnv('TAKTFUL_PORT_OFFSET', '');
      expect(playwrightConfig({ port: 4411 }).webServer.url).toBe(
        'http://localhost:4411'
      );
    });

    it.each(['ten', '1.5'])('refuses %s', (offset) => {
      vi.stubEnv('TAKTFUL_PORT_OFFSET', offset);
      expect(() => playwrightConfig({ port: 4411 })).toThrow(
        'is not a whole number'
      );
    });

    it('refuses a port it moves out of range', () => {
      vi.stubEnv('TAKTFUL_PORT_OFFSET', '70000');
      expect(() => playwrightConfig({ port: 4411 })).toThrow(
        'is 74411, not a port number'
      );
    });
  });
});
