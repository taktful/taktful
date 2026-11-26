import { defineConfig } from 'vitest/config';

// The benchmark of §6, run on its own with `pnpm bench`.
export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['bench/**/*.test.ts'],
    testTimeout: 30 * 60 * 1000,
    // A forced collection before each memory reading.
    pool: 'forks',
    execArgv: ['--expose-gc'],
  },
});
