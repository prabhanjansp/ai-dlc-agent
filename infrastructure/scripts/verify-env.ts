import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnvConfig } from '@ai-dlc/shared';

function main(): void {
  const envPath = resolve(process.cwd(), '.env');
  if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }

  const result = parseEnvConfig(process.env);
  if (!result.success) {
    console.error('[verify-env] Environment configuration validation failed:');
    for (const issue of result.issues) {
      console.error(`  - ${issue.path}: ${issue.message}`);
    }
    process.exitCode = 1;
    return;
  }

  const configuredProviders = [
    result.data.OPENAI_API_KEY ? 'openai' : null,
    result.data.ANTHROPIC_API_KEY ? 'anthropic' : null,
    result.data.GEMINI_API_KEY ? 'google' : null,
    result.data.GROQ_API_KEY ? 'groq' : null
  ].filter((p): p is string => p !== null);

  console.log(
    JSON.stringify({
      status: 'ok',
      nodeEnv: result.data.NODE_ENV,
      apiPort: result.data.API_PORT,
      configuredLlmProviders: configuredProviders,
      crossProviderReviewAvailable: configuredProviders.length >= 2,
      maxBudgetUsd: result.data.MAX_EXECUTION_BUDGET_USD,
      maxRepairAttempts: result.data.MAX_REPAIR_ATTEMPTS
    })
  );
}

main();
