import { defineConfig, devices } from '@playwright/test';
import { WEBGPU_FLAGS } from '../packages/tempo/playwright.config.ts';

// Loads every docs page in Chromium and runs every demo on it.
// TAKTFUL_PORT_OFFSET moves the port, as in the other packages.
const offset = Number(process.env.TAKTFUL_PORT_OFFSET?.trim() || '0');
const port = 4481 + offset;
const url = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: url },
  projects: [
    { name: 'chromium' },
    // The shader page again with WebGPU on SwiftShader, so its WGSL demo
    // runs and is scrubbed, not only its no-WebGPU message.
    {
      name: 'webgpu',
      grep: /(^| )shader$/,
      use: { launchOptions: { args: WEBGPU_FLAGS } },
    },
  ],
  webServer: {
    command: `vite --port ${port} --strictPort`,
    url,
    reuseExistingServer: false,
  },
});
