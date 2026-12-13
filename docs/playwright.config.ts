import { defineConfig, devices } from '@playwright/test';
import { WEBGPU_FLAGS } from '../packages/tempo/playwright.config.ts';

// Loads every docs page in Chromium and runs every demo on it, on the dev
// server. The `built` project runs built.spec.ts against `vite preview` of
// the built site (test:e2e builds first). TAKTFUL_PORT_OFFSET moves the
// ports, as in the other packages.
const offset = Number(process.env.TAKTFUL_PORT_OFFSET?.trim() || '0');
const port = 4481 + offset;
const url = `http://localhost:${port}`;
const previewPort = 4482 + offset;
const previewUrl = `http://localhost:${previewPort}`;

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: url },
  projects: [
    { name: 'chromium', testIgnore: /built\.spec/ },
    // The shader page again with WebGPU on SwiftShader, so its WGSL demo
    // runs and is scrubbed, not only its no-WebGPU message. SwiftShader is
    // slow: the page took 14 s alone and passed the 30 s default in a full
    // run on a loaded machine (issue 1, item 218).
    {
      name: 'webgpu',
      grep: /(^| )shader$/,
      timeout: 120_000,
      testIgnore: /built\.spec/,
      use: { launchOptions: { args: WEBGPU_FLAGS } },
    },
    {
      name: 'built',
      testMatch: /built\.spec/,
      use: { baseURL: previewUrl },
    },
  ],
  webServer: [
    {
      command: `vite --port ${port} --strictPort`,
      url,
      reuseExistingServer: false,
    },
    {
      command: `vite preview --port ${previewPort} --strictPort`,
      url: previewUrl,
      reuseExistingServer: false,
    },
  ],
});
