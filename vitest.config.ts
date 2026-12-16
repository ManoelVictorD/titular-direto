import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    testTimeout: 15000,
    poolOptions: {
      threads: { singleThread: true },
    },
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['src/**/*.ts'],
      exclude: ['src/__tests__/**'],
      // Elevação 16/12/2026: medido 83,2% stmts / 77,9% branch /
      // 81,9% funcs / 85,9% lines — threshold bloqueante abaixo do
      // medido, régua só sobe.
      thresholds: { statements: 80, branches: 75, functions: 80, lines: 82 },
    },
  },
});
