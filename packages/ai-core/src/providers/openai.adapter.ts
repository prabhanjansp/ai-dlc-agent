import OpenAI from 'openai';
import { ExternalIntegrationError } from '@ai-dlc/shared';
import type {
  LLMProviderAdapter,
  ProviderRawRequest,
  ProviderRawResponse
} from './types.js';

export interface OpenAIChatClientLike {
  chat: {
    completions: {
      create(params: {
        model: string;
        temperature?: number;
        max_completion_tokens?: number;
        messages: Array<{ role: 'system' | 'user'; content: string }>;
        response_format: {
          type: 'json_schema';
          json_schema: {
            name: string;
            strict: boolean;
            schema: Record<string, unknown>;
          };
        };
      }): Promise<{
        choices: Array<{ message: { content: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      }>;
    };
  };
}

export class OpenAIProviderAdapter implements LLMProviderAdapter {
  public readonly providerName = 'openai' as const;
  private readonly client: OpenAIChatClientLike;

  constructor(options: { apiKey?: string; client?: OpenAIChatClientLike } = {}) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env['OPENAI_API_KEY'];
      if (!apiKey) {
        throw new Error('OPENAI_API_KEY is required to initialize OpenAIProviderAdapter');
      }
      this.client = new OpenAI({ apiKey }) as unknown as OpenAIChatClientLike;
    }
  }

  public async generateStructuredJson(
    req: ProviderRawRequest
  ): Promise<ProviderRawResponse> {
    try {
      const completion = await this.client.chat.completions.create({
        model: req.modelId,
        temperature: req.temperature ?? 0.1,
        max_completion_tokens: req.maxOutputTokens ?? 4096,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt }
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: req.schemaName,
            strict: true,
            schema: req.jsonSchema
          }
        }
      });

      const content = completion.choices[0]?.message.content ?? '';
      return {
        rawJsonText: content,
        inputTokens: completion.usage?.prompt_tokens ?? 0,
        outputTokens: completion.usage?.completion_tokens ?? 0
      };
    } catch (error) {
      throw normalizeProviderError('openai', error);
    }
  }
}

export function normalizeProviderError(
  provider: string,
  error: unknown
): ExternalIntegrationError {
  if (error instanceof ExternalIntegrationError) {
    return error;
  }
  const statusObj = error as { status?: number; statusCode?: number; message?: string };
  const statusCode = statusObj?.status ?? statusObj?.statusCode;
  const retryable =
    statusCode === 408 ||
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    statusCode === 529;

  return new ExternalIntegrationError({
    provider,
    message: statusObj?.message ?? `LLM provider '${provider}' call failed`,
    statusCode,
    retryable,
    cause: error
  });
}
