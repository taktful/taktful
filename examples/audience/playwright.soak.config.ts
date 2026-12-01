import { playwrightConfig } from 'taktful/testing';
import { defineConfig } from '@playwright/test';

// The soak harness (docs/pages/soak.html): opt-in, `pnpm soak`,
// one test at a time so frame times are not shared with another browser.
const config = playwrightConfig({ port: 4445 });
export default defineConfig({
  ...config,
  testDir: 'soak',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
});
