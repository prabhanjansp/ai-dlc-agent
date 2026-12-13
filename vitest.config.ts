import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@ai-dlc/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@ai-dlc/database': path.resolve(__dirname, 'packages/database/src/index.ts'),
      '@ai-dlc/policy-engine': path.resolve(__dirname, 'packages/policy-engine/src/index.ts'),
      '@ai-dlc/ai-core': path.resolve(__dirname, 'packages/ai-core/src/index.ts')
    }
  },
  test: {
    globals: false,
    environment: 'node',
    include: ['packages/*/test/**/*.spec.ts', 'tests/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      include: ['packages/*/src/**/*.ts'],
      exclude: [
        'packages/*/src/generated/**',
        'packages/*/src/index.ts',
        'packages/*/src/**/types.ts'
      ]
    }
  }
});
