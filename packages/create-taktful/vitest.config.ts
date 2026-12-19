import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // template/ is built from examples/starter before the tests run.
    globalSetup: ['test/setup.ts'],
  },
});
