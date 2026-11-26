import { defineConfig, devices } from '@playwright/test';

// The page-writing tests in real Chromium (§6.18), against a small page that
// loads the library from source with `vite`. TAKTFUL_PORT_OFFSET moves
// the port, as in the other packages.
const offset = Number(process.env.TAKTFUL_PORT_OFFSET?.trim() || '0');
const port = 4471 + offset;
const url = `http://localhost:${port}`;

/**
 * WebGPU on SwiftShader in the headless shell, Playwright's browser for
 * headless Chromium (full Chromium gets no adapter): the five flags of
 * SHADER.md's spike. The `chromium` project keeps no WebGPU flag, so the
 * GLSL hashes stay as they are.
 */
export const WEBGPU_FLAGS = [
  '--enable-unsafe-webgpu',
  '--use-angle=swiftshader',
  '--use-webgpu-adapter=swiftshader',
  '--enable-features=Vulkan,VulkanFromANGLE',
  '--use-vulkan=swiftshader',
];

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: process.env.CI ? 'github' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: url },
  projects: [
    { name: 'chromium', testIgnore: /shader-wgsl/ },
    {
      name: 'webgpu',
      testMatch: /shader-wgsl.*\.spec\.ts/,
      use: { launchOptions: { args: WEBGPU_FLAGS } },
    },
  ],
  webServer: {
    command: `vite --port ${port} --strictPort`,
    cwd: 'e2e/fixture',
    url,
    reuseExistingServer: false,
  },
});
