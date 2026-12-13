import Anthropic from '@anthropic-ai/sdk';
import { normalizeProviderError } from './openai.adapter.js';
import type {
  LLMProviderAdapter,
  ProviderRawRequest,
  ProviderRawResponse
} from './types.js';

export interface AnthropicMessagesClientLike {
  messages: {
    create(params: {
      model: string;
      max_tokens: number;
      temperature?: number;
      system: string;
      messages: Array<{ role: 'user'; content: string }>;
      tools: Array<{
        name: string;
        description: string;
        input_schema: {
          type: 'object';
          properties?: unknown;
          required?: unknown;
          [key: string]: unknown;
        };
      }>;
      tool_choice: { type: 'tool'; name: string };
    }): Promise<{
      content: Array<
        | { type: 'tool_use'; name: string; input: unknown }
        | { type: 'text'; text: string }
      >;
      usage: { input_tokens: number; output_tokens: number };
    }>;
  };
}

export class AnthropicProviderAdapter implements LLMProviderAdapter {
  public readonly providerName = 'anthropic' as const;
  private readonly client: AnthropicMessagesClientLike;

  constructor(
    options: { apiKey?: string; client?: AnthropicMessagesClientLike } = {}
  ) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env['ANTHROPIC_API_KEY'];
      if (!apiKey) {
        throw new Error(
          'ANTHROPIC_API_KEY is required to initialize AnthropicProviderAdapter'
        );
      }
      this.client = new Anthropic({
        apiKey
      }) as unknown as AnthropicMessagesClientLike;
    }
  }

  public async generateStructuredJson(
    req: ProviderRawRequest
  ): Promise<ProviderRawResponse> {
    try {
      const response = await this.client.messages.create({
        model: req.modelId,
        max_tokens: req.maxOutputTokens ?? 4096,
        temperature: req.temperature ?? 0.1,
        system: req.systemPrompt,
        messages: [{ role: 'user', content: req.userPrompt }],
        tools: [
          {
            name: req.schemaName,
            description:
              'Emit the strictly typed structured response matching input_schema.',
            input_schema: {
              ...req.jsonSchema,
              type: 'object'
            }
          }
        ],
        tool_choice: { type: 'tool', name: req.schemaName }
      });

      const toolBlock = response.content.find(
        (b): b is { type: 'tool_use'; name: string; input: unknown } =>
          b.type === 'tool_use'
      );

      let rawJsonText = '';
      if (toolBlock) {
        rawJsonText =
          typeof toolBlock.input === 'string'
            ? toolBlock.input
            : JSON.stringify(toolBlock.input);
      } else {
        const textBlock = response.content.find(
          (b): b is { type: 'text'; text: string } => b.type === 'text'
        );
        rawJsonText = textBlock?.text ?? '';
      }

      return {
        rawJsonText,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens
      };
    } catch (error) {
      throw normalizeProviderError('anthropic', error);
    }
  }
}
