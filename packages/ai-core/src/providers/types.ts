import type { LlmProviderName } from '@ai-dlc/shared';

export interface ProviderRawRequest {
  readonly modelId: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly schemaName: string;
  readonly jsonSchema: Record<string, unknown>;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
}

export interface ProviderRawResponse {
  readonly rawJsonText: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface LLMProviderAdapter {
  readonly providerName: LlmProviderName;
  generateStructuredJson(req: ProviderRawRequest): Promise<ProviderRawResponse>;
}
