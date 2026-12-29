import { defineConfig } from 'vitest/config';

// Tests that drive the installed scripts start many Node processes, which is slow on Windows.
export default defineConfig({
  test: { testTimeout: 30_000 },
});
