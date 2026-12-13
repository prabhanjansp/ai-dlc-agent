import OpenAI from 'openai';
import { normalizeProviderError } from './openai.adapter.js';
import type {
  LLMProviderAdapter,
  ProviderRawRequest,
  ProviderRawResponse
} from './types.js';

export interface GroqChatClientLike {
  chat: {
    completions: {
      create(params: {
        model: string;
        temperature?: number;
        max_completion_tokens?: number;
        messages: Array<{ role: 'system' | 'user'; content: string }>;
        response_format: { type: 'json_object' };
      }): Promise<{
        choices: Array<{ message: { content: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      }>;
    };
  };
}

const GROQ_OPENAI_COMPATIBLE_BASE_URL = 'https://api.groq.com/openai/v1';

export class GroqProviderAdapter implements LLMProviderAdapter {
  public readonly providerName = 'groq' as const;
  private readonly client: GroqChatClientLike;

  constructor(options: { apiKey?: string; client?: GroqChatClientLike } = {}) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env['GROQ_API_KEY'];
      if (!apiKey) {
        throw new Error(
          'GROQ_API_KEY is required to initialize GroqProviderAdapter'
        );
      }
      this.client = new OpenAI({
        apiKey,
        baseURL: GROQ_OPENAI_COMPATIBLE_BASE_URL
      }) as unknown as GroqChatClientLike;
    }
  }

  public async generateStructuredJson(
    req: ProviderRawRequest
  ): Promise<ProviderRawResponse> {
    const schemaInstruction = [
      req.systemPrompt,
      '',
      `OUTPUT CONTRACT: Return ONLY a valid JSON object conforming strictly to the JSON Schema '${req.schemaName}' below (no markdown fences, no commentary):`,
      JSON.stringify(req.jsonSchema)
    ].join('\n');

    try {
      const completion = await this.client.chat.completions.create({
        model: req.modelId,
        temperature: req.temperature ?? 0.1,
        max_completion_tokens: req.maxOutputTokens ?? 4096,
        messages: [
          { role: 'system', content: schemaInstruction },
          { role: 'user', content: req.userPrompt }
        ],
        response_format: { type: 'json_object' }
      });

      const content = completion.choices[0]?.message.content ?? '';
      return {
        rawJsonText: content,
        inputTokens: completion.usage?.prompt_tokens ?? 0,
        outputTokens: completion.usage?.completion_tokens ?? 0
      };
    } catch (error) {
      throw normalizeProviderError('groq', error);
    }
  }
}
