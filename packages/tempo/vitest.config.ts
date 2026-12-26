import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
    // For a loaded machine, where tests of about 2 s went past vitest's 5 s
    // and one of 0.35 s took 21 s (issue 1, item 305). Nothing waits for it
    // but a test that hangs: a test of speed measures its own time. Longer
    // tests have a limit of their own.
    testTimeout: 60_000,
  },
});
