import { BudgetExceededError, type LlmProviderName } from '@ai-dlc/shared';

export interface ModelTokenPricingPerMillion {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
}

const DEFAULT_CONSERVATIVE_PRICING: ModelTokenPricingPerMillion = {
  inputUsdPerMillion: 3.0,
  outputUsdPerMillion: 15.0
};

const MODEL_PRICING_TABLE: Readonly<Record<string, ModelTokenPricingPerMillion>> = {
  'gpt-4.1-mini': { inputUsdPerMillion: 0.4, outputUsdPerMillion: 1.6 },
  'gpt-4.1': { inputUsdPerMillion: 2.0, outputUsdPerMillion: 8.0 },
  'gpt-4o-mini': { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 },
  'gpt-4o': { inputUsdPerMillion: 2.5, outputUsdPerMillion: 10.0 },
  'claude-3-5-haiku-latest': { inputUsdPerMillion: 0.8, outputUsdPerMillion: 4.0 },
  'claude-sonnet-4-20250514': { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  'claude-3-7-sonnet-latest': { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  'gemini-2.5-flash': { inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5 },
  'gemini-2.5-pro': { inputUsdPerMillion: 1.25, outputUsdPerMillion: 10.0 },
  'gemini-2.0-flash': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.4 },
  'llama-3.3-70b-versatile': { inputUsdPerMillion: 0.59, outputUsdPerMillion: 0.79 },
  'llama-3.1-8b-instant': { inputUsdPerMillion: 0.05, outputUsdPerMillion: 0.08 },
  'qwen/qwen3-32b': { inputUsdPerMillion: 0.29, outputUsdPerMillion: 0.59 },
  'openai/gpt-oss-120b': { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 }
};

export function estimateGenerationCostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number
): number {
  const pricing = MODEL_PRICING_TABLE[modelId] ?? DEFAULT_CONSERVATIVE_PRICING;
  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * pricing.inputUsdPerMillion;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * pricing.outputUsdPerMillion;
  return Number((inputCost + outputCost).toFixed(6));
}

export interface ExecutionBudgetOptions {
  readonly maxBudgetUsd: number;
  readonly maxTotalTokens: number;
}

export interface UsageSnapshot {
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalTokens: number;
  readonly totalCostUsd: number;
  readonly maxBudgetUsd: number;
  readonly maxTotalTokens: number;
}

export class ExecutionBudgetTracker {
  private readonly maxBudgetUsd: number;
  private readonly maxTotalTokens: number;
  private promptTokens = 0;
  private completionTokens = 0;
  private costUsd = 0;

  constructor(options: ExecutionBudgetOptions) {
    this.maxBudgetUsd = options.maxBudgetUsd;
    this.maxTotalTokens = options.maxTotalTokens;
  }

  public getSnapshot(): UsageSnapshot {
    return {
      totalPromptTokens: this.promptTokens,
      totalCompletionTokens: this.completionTokens,
      totalTokens: this.promptTokens + this.completionTokens,
      totalCostUsd: Number(this.costUsd.toFixed(6)),
      maxBudgetUsd: this.maxBudgetUsd,
      maxTotalTokens: this.maxTotalTokens
    };
  }

  public assertWithinBudget(): void {
    const snap = this.getSnapshot();
    if (snap.totalCostUsd >= this.maxBudgetUsd) {
      throw new BudgetExceededError(
        `Cumulative spend $${snap.totalCostUsd.toFixed(4)} reached ceiling $${this.maxBudgetUsd.toFixed(4)}`,
        {
          currentCostUsd: snap.totalCostUsd,
          maxBudgetUsd: this.maxBudgetUsd,
          currentTotalTokens: snap.totalTokens,
          maxTotalTokens: this.maxTotalTokens
        }
      );
    }
    if (snap.totalTokens >= this.maxTotalTokens) {
      throw new BudgetExceededError(
        `Cumulative token usage ${snap.totalTokens} reached ceiling ${this.maxTotalTokens}`,
        {
          currentCostUsd: snap.totalCostUsd,
          maxBudgetUsd: this.maxBudgetUsd,
          currentTotalTokens: snap.totalTokens,
          maxTotalTokens: this.maxTotalTokens
        }
      );
    }
  }

  public recordCallUsage(params: {
    provider: LlmProviderName;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
  }): { callCostUsd: number; snapshot: UsageSnapshot } {
    const callCostUsd = estimateGenerationCostUsd(
      params.modelId,
      params.inputTokens,
      params.outputTokens
    );
    this.promptTokens += Math.max(0, params.inputTokens);
    this.completionTokens += Math.max(0, params.outputTokens);
    this.costUsd = Number((this.costUsd + callCostUsd).toFixed(6));

    const snapshot = this.getSnapshot();
    if (
      snapshot.totalCostUsd > this.maxBudgetUsd ||
      snapshot.totalTokens > this.maxTotalTokens
    ) {
      throw new BudgetExceededError(
        `Call (${params.provider}:${params.modelId}) pushed execution beyond configured budget ($${snapshot.totalCostUsd.toFixed(4)} / $${this.maxBudgetUsd.toFixed(4)}, ${snapshot.totalTokens} / ${this.maxTotalTokens} tokens)`,
        {
          currentCostUsd: snapshot.totalCostUsd,
          maxBudgetUsd: this.maxBudgetUsd,
          currentTotalTokens: snapshot.totalTokens,
          maxTotalTokens: this.maxTotalTokens
        }
      );
    }

    return { callCostUsd, snapshot };
  }
}
