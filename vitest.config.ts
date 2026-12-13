import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@ai-dlc/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@ai-dlc/database': path.resolve(__dirname, 'packages/database/src/index.ts'),
      '@ai-dlc/policy-engine': path.resolve(__dirname, 'packages/policy-engine/src/index.ts'),
      '@ai-dlc/ai-core': path.resolve(__dirname, 'packages/ai-core/src/index.ts'),
      '@ai-dlc/skills': path.resolve(__dirname, 'packages/skills/src/index.ts'),
      '@ai-dlc/integrations': path.resolve(__dirname, 'packages/integrations/src/index.ts'),
      '@ai-dlc/mcp': path.resolve(__dirname, 'packages/mcp/src/index.ts'),
      '@ai-dlc/execution-engine': path.resolve(__dirname, 'packages/execution-engine/src/index.ts'),
      '@ai-dlc/quality-engine': path.resolve(__dirname, 'packages/quality-engine/src/index.ts'),
      '@ai-dlc/agents': path.resolve(__dirname, 'packages/agents/src/index.ts'),
      '@ai-dlc/orchestrator': path.resolve(__dirname, 'packages/orchestrator/src/index.ts')
    }
  },
  test: {
    globals: false,
    environment: 'node',
    include: [
      'packages/*/test/**/*.spec.ts',
      'apps/*/test/**/*.spec.ts',
      'tests/**/*.spec.ts'
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
      exclude: [
        'packages/*/src/generated/**',
        'packages/*/src/index.ts',
        'packages/*/src/**/types.ts',
        'apps/*/src/main.ts'
      ]
    }
  }
});
