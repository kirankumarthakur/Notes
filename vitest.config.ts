import { defineConfig } from 'vitest/config';

/**
 * One runner for every workspace. Tests live next to the code they cover
 * (`foo.ts` → `foo.test.ts`). The default environment is Node; a test that
 * needs a DOM opts in with a `// @vitest-environment happy-dom` docblock.
 */
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 20_000,
  },
});
