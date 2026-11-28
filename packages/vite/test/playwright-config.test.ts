import { afterEach, describe, expect, it, vi } from 'vitest';
import { playwrightConfig } from '../src/playwright-config.ts';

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
