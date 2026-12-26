import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/unit/**/*.test.{ts,tsx}', 'tests/component/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/entrypoints/**', 'src/types/**', 'src/**/*.d.ts'],
      thresholds: {
        lines: 42,
        statements: 40,
        branches: 32,
        functions: 32,
        'src/app/sidebar/**': { lines: 5 },
        'src/app/rail/**': { lines: 6 },
        'src/app/overlay/**': { lines: 21 },
      },
    },
  },
});
