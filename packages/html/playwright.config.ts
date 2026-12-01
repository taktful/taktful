/// <reference types="node" />
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// html's trees against each browser's own parser, in Playwright's Chromium
// and in Chrome for Testing 115 (vMix's Chromium), on a small page that
// loads the library from source with `vite`. TAKTFUL_PORT_OFFSET moves the
// port, as in the other packages.
const offset = Number(process.env.TAKTFUL_PORT_OFFSET?.trim() || '0');
const port = 4491 + offset;
const url = `http://localhost:${port}`;

/** Chrome for Testing 115, where it is installed; its tests skip elsewhere. */
export const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: process.env.CI ? 'github' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: url },
  projects: [
    { name: 'chromium' },
    {
      name: 'chrome-115',
      use: existsSync(CHROME_115)
        ? { launchOptions: { executablePath: CHROME_115 } }
        : {},
    },
  ],
  webServer: {
    command: `vite --port ${port} --strictPort`,
    cwd: 'e2e/fixture',
    url,
    reuseExistingServer: false,
  },
});
