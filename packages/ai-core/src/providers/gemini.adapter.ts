import { GoogleGenAI } from '@google/genai';
import { normalizeProviderError } from './openai.adapter.js';
import type {
  LLMProviderAdapter,
  ProviderRawRequest,
  ProviderRawResponse
} from './types.js';

export interface GeminiModelsClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config: {
        systemInstruction: string;
        temperature?: number;
        maxOutputTokens?: number;
        responseMimeType: 'application/json';
        responseJsonSchema: Record<string, unknown>;
      };
    }): Promise<{
      text?: string;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    }>;
  };
}

export class GeminiProviderAdapter implements LLMProviderAdapter {
  public readonly providerName = 'google' as const;
  private readonly client: GeminiModelsClientLike;

  constructor(options: { apiKey?: string; client?: GeminiModelsClientLike } = {}) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env['GEMINI_API_KEY'];
      if (!apiKey) {
        throw new Error(
          'GEMINI_API_KEY is required to initialize GeminiProviderAdapter'
        );
      }
      this.client = new GoogleGenAI({
        apiKey
      }) as unknown as GeminiModelsClientLike;
    }
  }

  public async generateStructuredJson(
    req: ProviderRawRequest
  ): Promise<ProviderRawResponse> {
    try {
      const response = await this.client.models.generateContent({
        model: req.modelId,
        contents: req.userPrompt,
        config: {
          systemInstruction: req.systemPrompt,
          temperature: req.temperature ?? 0.1,
          maxOutputTokens: req.maxOutputTokens ?? 4096,
          responseMimeType: 'application/json',
          responseJsonSchema: req.jsonSchema
        }
      });

      return {
        rawJsonText: response.text ?? '',
        inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0
      };
    } catch (error) {
      throw normalizeProviderError('google', error);
    }
  }
}
