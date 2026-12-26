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
        lines: 83,
        statements: 80,
        branches: 73,
        functions: 79,
        'src/app/**': { lines: 87 },
        'src/app/sidebar/**': { lines: 90 },
        'src/app/rail/**': { lines: 93 },
        'src/app/overlay/**': { lines: 88 },
        'src/features/conversations/**': {
          lines: 90,
          statements: 90,
          branches: 85,
          functions: 90,
        },
        'src/gemini/**': {
          lines: 90,
          statements: 88,
          branches: 80,
          functions: 90,
        },
      },
    },
  },
});
