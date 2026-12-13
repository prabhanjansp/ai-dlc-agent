import * as z from 'zod';
import {
  type AgentRole,
  ExternalIntegrationError,
  type LlmProviderName,
  type LlmProviderSpec,
  type ModelTier,
  parseModelSpec,
  StructuredOutputValidationError,
  type WorkflowState
} from '@ai-dlc/shared';
import type { ExecutionBudgetTracker } from './budget.js';
import type { RegisteredPromptTemplate } from './prompt-registry.js';
import type { LLMProviderAdapter } from './providers/types.js';
import { runTracedGeneration } from './telemetry.js';

const ROLE_TO_DEFAULT_TIER: Readonly<Record<AgentRole, ModelTier>> = {
  ORCHESTRATOR: 'fast-structured',
  JIRA: 'fast-structured',
  REQUIREMENT_ANALYSIS: 'fast-structured',
  REPO_ANALYSIS: 'deep-reasoning',
  ARCHITECTURE: 'deep-reasoning',
  DEVELOPMENT: 'deep-reasoning',
  TESTING: 'deep-reasoning',
  SECURITY_QA: 'independent-critic',
  CODE_REVIEW: 'independent-critic',
  PR_MANAGEMENT: 'fast-structured',
  DOCUMENTATION: 'fast-structured'
};

const FALLBACK_MODEL_BY_PROVIDER: Readonly<Record<LlmProviderName, string>> = {
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-20250514',
  google: 'gemini-2.5-pro',
  groq: 'llama-3.3-70b-versatile'
};

export interface ModelRoutingConfig {
  readonly fastModelSpec: string;
  readonly reasoningModelSpec: string;
  readonly reviewerModelSpec: string;
  readonly maxTransientRetries?: number;
  readonly maxSchemaRepairAttempts?: number;
  readonly retryBaseDelayMs?: number;
}

export interface StructuredGenerationInput<TSchema extends z.ZodType> {
  readonly executionId: string;
  readonly jiraKey?: string;
  readonly agentRole: AgentRole;
  readonly workflowState: WorkflowState;
  readonly promptTemplate: RegisteredPromptTemplate;
  readonly userPrompt: string;
  readonly schemaName: string;
  readonly outputSchema: TSchema;
  readonly budgetTracker: ExecutionBudgetTracker;
  readonly overrideTier?: ModelTier;
  readonly authorProviderToDifferentiateFrom?: LlmProviderName;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
}

export interface StructuredGenerationOutput<TData> {
  readonly data: TData;
  readonly provider: LlmProviderName;
  readonly modelId: string;
  readonly promptTemplateId: string;
  readonly promptVersion: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
  readonly schemaRepairAttemptsUsed: number;
  readonly observationId: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MultiProviderLLMClient {
  private readonly adapters = new Map<LlmProviderName, LLMProviderAdapter>();
  private readonly config: Required<ModelRoutingConfig>;

  constructor(
    adapters: ReadonlyArray<LLMProviderAdapter>,
    config: ModelRoutingConfig
  ) {
    for (const adapter of adapters) {
      this.adapters.set(adapter.providerName, adapter);
    }
    this.config = {
      fastModelSpec: config.fastModelSpec,
      reasoningModelSpec: config.reasoningModelSpec,
      reviewerModelSpec: config.reviewerModelSpec,
      maxTransientRetries: config.maxTransientRetries ?? 3,
      maxSchemaRepairAttempts: config.maxSchemaRepairAttempts ?? 2,
      retryBaseDelayMs: config.retryBaseDelayMs ?? 250
    };
  }

  public resolveModelForRole(
    agentRole: AgentRole,
    overrideTier?: ModelTier,
    authorProviderToDifferentiateFrom?: LlmProviderName
  ): LlmProviderSpec {
    if (this.adapters.size === 0) {
      throw new Error('No LLM provider adapters are registered in MultiProviderLLMClient');
    }

    const tier = overrideTier ?? ROLE_TO_DEFAULT_TIER[agentRole];
    const specStr =
      tier === 'fast-structured'
        ? this.config.fastModelSpec
        : tier === 'deep-reasoning'
          ? this.config.reasoningModelSpec
          : this.config.reviewerModelSpec;

    const preferred = parseModelSpec(specStr);
    const authorProvider =
      authorProviderToDifferentiateFrom ??
      parseModelSpec(this.config.reasoningModelSpec).provider;

    // Cross-provider independence guarantee for CODE_REVIEW / independent-critic
    if (
      tier === 'independent-critic' &&
      this.adapters.size >= 2 &&
      preferred.provider === authorProvider
    ) {
      for (const availableProvider of this.adapters.keys()) {
        if (availableProvider !== authorProvider) {
          return {
            provider: availableProvider,
            modelId: FALLBACK_MODEL_BY_PROVIDER[availableProvider]
          };
        }
      }
    }

    // If preferred provider key is configured, use it; otherwise fall back cleanly to an active registered provider
    if (this.adapters.has(preferred.provider)) {
      return preferred;
    }

    const firstAvailable = this.adapters.keys().next().value as LlmProviderName;
    return {
      provider: firstAvailable,
      modelId: FALLBACK_MODEL_BY_PROVIDER[firstAvailable]
    };
  }

  public async generateStructured<TSchema extends z.ZodType>(
    input: StructuredGenerationInput<TSchema>
  ): Promise<StructuredGenerationOutput<z.infer<TSchema>>> {
    input.budgetTracker.assertWithinBudget();

    const resolvedSpec = this.resolveModelForRole(
      input.agentRole,
      input.overrideTier,
      input.authorProviderToDifferentiateFrom
    );
    const adapter = this.adapters.get(resolvedSpec.provider);
    if (!adapter) {
      throw new Error(`Adapter for provider '${resolvedSpec.provider}' not available`);
    }

    const jsonSchema = z.toJSONSchema(input.outputSchema) as Record<
      string,
      unknown
    >;
    const startMs = Date.now();

    let cumulativeInputTokens = 0;
    let cumulativeOutputTokens = 0;
    let cumulativeCostUsd = 0;
    let repairAttemptsUsed = 0;

    const traced = await runTracedGeneration<z.infer<TSchema>>(
      {
        executionId: input.executionId,
        jiraKey: input.jiraKey,
        agentRole: input.agentRole,
        workflowState: input.workflowState,
        provider: resolvedSpec.provider,
        modelId: resolvedSpec.modelId,
        promptTemplateId: input.promptTemplate.id,
        promptVersion: input.promptTemplate.promptVersion,
        systemPrompt: input.promptTemplate.systemInstructions,
        userPrompt: input.userPrompt
      },
      async () => {
        let activeUserPrompt = input.userPrompt;
        let lastValidationIssues: string[] = [];

        for (
          let schemaAttempt = 0;
          schemaAttempt <= this.config.maxSchemaRepairAttempts;
          schemaAttempt++
        ) {
          const rawResponse = await this.invokeWithTransientRetry(adapter, {
            modelId: resolvedSpec.modelId,
            systemPrompt: input.promptTemplate.systemInstructions,
            userPrompt: activeUserPrompt,
            schemaName: input.schemaName,
            jsonSchema,
            temperature: input.temperature,
            maxOutputTokens: input.maxOutputTokens
          });

          const recorded = input.budgetTracker.recordCallUsage({
            provider: resolvedSpec.provider,
            modelId: resolvedSpec.modelId,
            inputTokens: rawResponse.inputTokens,
            outputTokens: rawResponse.outputTokens
          });

          cumulativeInputTokens += rawResponse.inputTokens;
          cumulativeOutputTokens += rawResponse.outputTokens;
          cumulativeCostUsd = Number(
            (cumulativeCostUsd + recorded.callCostUsd).toFixed(6)
          );

          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(rawResponse.rawJsonText);
          } catch (parseErr) {
            lastValidationIssues = [
              `Invalid JSON syntax: ${parseErr instanceof Error ? parseErr.message : 'parse error'}`
            ];
            if (schemaAttempt < this.config.maxSchemaRepairAttempts) {
              repairAttemptsUsed += 1;
              activeUserPrompt = buildSchemaRepairPrompt(
                input.userPrompt,
                rawResponse.rawJsonText,
                lastValidationIssues
              );
              continue;
            }
            break;
          }

          const validated = input.outputSchema.safeParse(parsedJson);
          if (validated.success) {
            return {
              result: validated.data,
              inputTokens: cumulativeInputTokens,
              outputTokens: cumulativeOutputTokens,
              costUsd: cumulativeCostUsd
            };
          }

          lastValidationIssues = validated.error.issues.map(
            (iss) => `${iss.path.join('.') || '<root>'}: ${iss.message}`
          );
          if (schemaAttempt < this.config.maxSchemaRepairAttempts) {
            repairAttemptsUsed += 1;
            activeUserPrompt = buildSchemaRepairPrompt(
              input.userPrompt,
              rawResponse.rawJsonText,
              lastValidationIssues
            );
          }
        }

        throw new StructuredOutputValidationError(
          `Structured output failed Zod schema '${input.schemaName}' after ${this.config.maxSchemaRepairAttempts + 1} attempts`,
          lastValidationIssues
        );
      }
    );

    return {
      data: traced.result,
      provider: resolvedSpec.provider,
      modelId: resolvedSpec.modelId,
      promptTemplateId: input.promptTemplate.id,
      promptVersion: input.promptTemplate.promptVersion,
      inputTokens: traced.inputTokens,
      outputTokens: traced.outputTokens,
      estimatedCostUsd: traced.costUsd,
      latencyMs: Date.now() - startMs,
      schemaRepairAttemptsUsed: repairAttemptsUsed,
      observationId: traced.observationId
    };
  }

  private async invokeWithTransientRetry(
    adapter: LLMProviderAdapter,
    req: Parameters<LLMProviderAdapter['generateStructuredJson']>[0]
  ): Promise<Awaited<ReturnType<LLMProviderAdapter['generateStructuredJson']>>> {
    let attempt = 0;
    while (true) {
      try {
        return await adapter.generateStructuredJson(req);
      } catch (error) {
        const isRetryable =
          error instanceof ExternalIntegrationError && error.retryable;
        if (!isRetryable || attempt >= this.config.maxTransientRetries) {
          throw error;
        }
        const backoff =
          this.config.retryBaseDelayMs * Math.pow(2, attempt) +
          Math.floor(Math.random() * Math.max(1, this.config.retryBaseDelayMs));
        attempt += 1;
        await sleep(backoff);
      }
    }
  }
}

function buildSchemaRepairPrompt(
  originalUserPrompt: string,
  previousInvalidOutput: string,
  issues: ReadonlyArray<string>
): string {
  return [
    originalUserPrompt,
    '',
    '---',
    'SCHEMA REPAIR REQUIRED: Your previous output failed strict JSON Schema validation.',
    `Previous invalid output:\n${previousInvalidOutput.slice(0, 2000)}`,
    'Validation errors to fix:',
    ...issues.map((i) => `- ${i}`),
    'Return ONLY valid JSON conforming strictly to the schema.'
  ].join('\n');
}
