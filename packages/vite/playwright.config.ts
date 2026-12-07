import { defineConfig } from '@playwright/test';
import { playwrightConfig } from './src/testing.ts';

// The package's own browser tests, against the project in e2e/fixture: the
// dev harness on `vite dev` (the `harness` project), the conformance suite
// on the built folder (`chromium`).
const harness = playwrightConfig({
  port: 4461,
  harness: true,
  root: 'e2e/fixture',
});
const built = playwrightConfig({ port: 4462, root: 'e2e/fixture' });

export default defineConfig({
  ...built,
  testDir: 'e2e',
  projects: [
    {
      name: 'harness',
      testMatch: 'harness.spec.ts',
      use: { ...harness.use, viewport: { width: 1920, height: 1080 } },
      // One test at a time (issue 1, item 157): a test touches the board
      // module's stamp, and Vite reloads every harness page open on the
      // server for it, whichever graphic it shows, as a reload for an
      // edit, which puts an on-air graphic back on air. Run beside it,
      // another harness test could see its page reload in the middle. A
      // limit on the project, not a serial file, so it holds with
      // --repeat-each too and a failure skips nothing. No other test in
      // this package touches a fixture file.
      workers: 1,
    },
    {
      name: 'chromium',
      testIgnore: 'harness.spec.ts',
      use: { viewport: { width: 1920, height: 1080 } },
    },
  ],
  // The harness's dev server optimizes dependencies afresh at every start
  // (--force, from playwrightConfig), from a scan of every graphic. With the
  // cache of an earlier run, Vite skips that scan, finds a dependency a
  // fixture edit added only once a page imports it, and when optimizing it
  // changes what it had served (gsap/all beside gsap), reloads every open
  // page in the middle of its test.
  webServer: [harness.webServer, built.webServer],
});
