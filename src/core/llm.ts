import OpenAI from 'openai';
import type { LlmConfig } from '../types.js';

export interface LlmCompletionResult {
  text: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface LlmClient {
  complete(systemPrompt: string, userPrompt: string): Promise<LlmCompletionResult>;
}

function isLocalEndpoint(baseURL: string): boolean {
  try {
    const parsed = new URL(baseURL);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function isReasoningActive(config: LlmConfig): boolean {
  return Boolean(config.reasoningEffort && config.reasoningEffort !== 'none');
}

export function buildChatCompletionParams(
  config: LlmConfig,
  systemPrompt: string,
  userPrompt: string,
): Record<string, unknown> {
  const useReasoning = isReasoningActive(config);
  const params: Record<string, unknown> = {
    model: config.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  if (useReasoning && config.reasoningEffort) {
    params.reasoning_effort = config.reasoningEffort;
  } else if (!useReasoning && config.temperature !== undefined) {
    params.temperature = config.temperature;
  }

  if (config.maxTokens !== undefined) {
    if (useReasoning) {
      params.max_completion_tokens = config.maxTokens;
    } else {
      params.max_tokens = config.maxTokens;
    }
  }

  if (config.extraBody) {
    Object.assign(params, config.extraBody);
  }

  return params;
}

export function buildResponsesParams(
  config: LlmConfig,
  systemPrompt: string,
  userPrompt: string,
): Record<string, unknown> {
  const useReasoning = isReasoningActive(config);
  const params: Record<string, unknown> = {
    model: config.model,
    instructions: systemPrompt,
    input: userPrompt,
  };

  if (useReasoning && config.reasoningEffort) {
    params.reasoning = { effort: config.reasoningEffort };
  } else if (!useReasoning && config.temperature !== undefined) {
    params.temperature = config.temperature;
  }

  if (config.maxTokens !== undefined) {
    params.max_output_tokens = config.maxTokens;
  }

  if (config.extraBody) {
    Object.assign(params, config.extraBody);
  }

  return params;
}

export class OpenAILlmClient implements LlmClient {
  private readonly config: LlmConfig;
  private readonly client: OpenAI;

  constructor(config: LlmConfig) {
    this.config = config;
    const apiKey = config.apiKey?.trim();
    if (!apiKey && !isLocalEndpoint(config.baseURL)) {
      throw new Error(
        'Missing LLM API key. Set OPENAI_API_KEY / DAILY_SYNC_API_KEY, configure llm.apiKey in config, or pass --api-key.',
      );
    }

    this.client = new OpenAI({
      apiKey: apiKey || 'local-no-key',
      baseURL: config.baseURL,
      timeout: config.timeoutMs,
      maxRetries: config.maxRetries,
    });
  }

  async complete(
    systemPrompt: string,
    userPrompt: string,
  ): Promise<LlmCompletionResult> {
    if (this.config.apiMode === 'responses') {
      const payload = buildResponsesParams(this.config, systemPrompt, userPrompt);
      const response = await this.client.responses.create(
        payload as unknown as Parameters<OpenAI['responses']['create']>[0],
      );
      const respObj = response as unknown as {
        output_text?: string;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
        };
      };
      const text = respObj.output_text?.trim() ?? '';
      if (!text) {
        throw new Error('LLM responses API returned empty output_text.');
      }
      return {
        text,
        usage: respObj.usage
          ? {
              inputTokens: respObj.usage.input_tokens,
              outputTokens: respObj.usage.output_tokens,
              totalTokens: respObj.usage.total_tokens,
            }
          : undefined,
      };
    }

    const payload = buildChatCompletionParams(this.config, systemPrompt, userPrompt);
    const response = await this.client.chat.completions.create(
      payload as unknown as Parameters<OpenAI['chat']['completions']['create']>[0],
    );
    const completion = response as unknown as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    const text = completion.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) {
      throw new Error('LLM chat completion returned empty content.');
    }

    return {
      text,
      usage: completion.usage
        ? {
            inputTokens: completion.usage.prompt_tokens,
            outputTokens: completion.usage.completion_tokens,
            totalTokens: completion.usage.total_tokens,
          }
        : undefined,
    };
  }
}
