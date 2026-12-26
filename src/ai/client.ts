import { redactSecrets } from '@/platform/redact';
import { chatCompletionsUrl, modelsUrl } from './config';
import { AiError, asAiError, mapHttpStatus } from './errors';
import {
  DEFAULT_MAX_SSE_BUFFER_CHARS,
  extractChatChunk,
  parseSseJson,
  SSE_DONE,
  SseBufferLimitError,
  SseDecoder,
} from './sse';
import type { ChatMessage, ProviderConfig } from './types';

export const MAX_ERROR_BODY_BYTES = 16 * 1024;
export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_STREAM_BYTES = 8 * 1024 * 1024;
export const MAX_OUTPUT_CHARS = 512 * 1024;
export const MAX_SSE_BUFFER_CHARS = DEFAULT_MAX_SSE_BUFFER_CHARS;

const utf8Encoder = new TextEncoder();

export interface CompletionOptions {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  onDelta?: (text: string) => void;
}

export interface CompletionResult {
  text: string;
  usage: unknown;
}

function authHeaders(config: ProviderConfig, accept: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: accept,
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
  };
}

function requestBody(config: ProviderConfig, options: CompletionOptions): Record<string, unknown> {
  const maxTokens = options.maxTokens ?? config.maxOutputTokens;
  const usesReasoning = config.reasoningEffort !== 'default' || config.thinkingBudget > 0;
  const body: Record<string, unknown> = {
    model: config.model,
    messages: options.messages,
    max_tokens: maxTokens,
    stream: options.stream ?? false,
  };

  if (!usesReasoning) {
    body.temperature = options.temperature ?? config.temperature;
  }
  if (config.reasoningEffort !== 'default') {
    body.reasoning_effort = config.reasoningEffort === 'none' ? 'minimal' : config.reasoningEffort;
  }
  if (config.thinkingBudget > 0 && maxTokens > 1) {
    const budget = Math.min(config.thinkingBudget, maxTokens - 1);
    if (budget > 0) {
      body.thinking = { type: 'enabled', budget_tokens: budget };
    }
  }

  return body;
}

function providerErrorMessage(
  value: unknown,
  secrets?: readonly (string | null | undefined)[],
): string {
  if (typeof value === 'string') return redactSecrets(value, secrets).slice(0, 500);
  if (value && typeof value === 'object') {
    const message = (value as { message?: unknown }).message;
    if (typeof message === 'string') return redactSecrets(message, secrets).slice(0, 500);
  }
  return 'The provider returned an error.';
}

function parseContentLength(response: Response): number | null {
  const raw = response.headers?.get('content-length');
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function cancelBody(body: ReadableStream<Uint8Array> | null | undefined): Promise<void> {
  if (!body) return;
  if (typeof body.cancel === 'function') {
    await body.cancel().catch(() => {});
    return;
  }
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    try {
      await reader.cancel().catch(() => {});
    } finally {
      reader.releaseLock();
    }
  }
}

async function readTextPrefix(response: Response, maxBytes: number): Promise<string> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parts: string[] = [];
    let bytesRead = 0;
    let reachedEof = false;

    try {
      while (bytesRead < maxBytes) {
        const { done, value } = await reader.read();
        if (done) {
          reachedEof = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;

        const remaining = maxBytes - bytesRead;
        if (value.byteLength > remaining) {
          parts.push(decoder.decode(value.subarray(0, remaining), { stream: true }));
          bytesRead = maxBytes;
          break;
        }

        parts.push(decoder.decode(value, { stream: true }));
        bytesRead += value.byteLength;
      }
      parts.push(decoder.decode());
      return parts.join('');
    } catch {
      return '';
    } finally {
      if (!reachedEof) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }
  }

  if (typeof response.text === 'function') {
    const text = await response.text().catch(() => '');
    return text.slice(0, maxBytes);
  }

  return '';
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = parseContentLength(response);
  if (contentLength !== null && contentLength > maxBytes) {
    await cancelBody(response.body);
    throw new AiError(
      'parse_error',
      'The provider JSON response exceeded the maximum allowed size.',
    );
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parts: string[] = [];
    let bytesRead = 0;
    let reachedEof = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          reachedEof = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;

        bytesRead += value.byteLength;
        if (bytesRead > maxBytes) {
          throw new AiError(
            'parse_error',
            'The provider JSON response exceeded the maximum allowed size.',
          );
        }

        parts.push(decoder.decode(value, { stream: true }));
      }
      parts.push(decoder.decode());
    } finally {
      if (!reachedEof) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }

    try {
      return JSON.parse(parts.join('')) as unknown;
    } catch {
      return null;
    }
  }

  if (typeof response.text === 'function') {
    const text = await response.text();
    if (text.length > maxBytes || utf8Encoder.encode(text).byteLength > maxBytes) {
      throw new AiError(
        'parse_error',
        'The provider JSON response exceeded the maximum allowed size.',
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }

  if (typeof response.json === 'function') {
    let parsed: unknown;
    try {
      parsed = (await response.json()) as unknown;
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError')
      ) {
        throw error;
      }
      return null;
    }

    const serialized = JSON.stringify(parsed);
    if (
      serialized !== undefined &&
      (serialized.length > maxBytes || utf8Encoder.encode(serialized).byteLength > maxBytes)
    ) {
      throw new AiError(
        'parse_error',
        'The provider JSON response exceeded the maximum allowed size.',
      );
    }
    return parsed;
  }

  return null;
}

async function consumeStream(
  body: ReadableStream<Uint8Array>,
  onDelta: ((text: string) => void) | undefined,
  secrets?: readonly (string | null | undefined)[],
): Promise<CompletionResult> {
  const reader = body.getReader();
  const decoder = new SseDecoder({ maxBufferChars: MAX_SSE_BUFFER_CHARS });
  let text = '';
  let usage: unknown = null;
  let done = false;
  let totalBytes = 0;

  const handleEvents = (events: string[]) => {
    for (const data of events) {
      if (data === SSE_DONE) {
        done = true;
        return;
      }
      // A finish_reason only closes one choice; OpenAI-compatible streams can
      // still send a trailing usage chunk before [DONE].
      const parsed = parseSseJson(data);
      if (parsed === null) continue;

      const record = parsed as Record<string, unknown>;
      if (record.error) {
        throw new AiError('provider_error', providerErrorMessage(record.error, secrets));
      }

      const chunk = extractChatChunk(parsed);
      if (chunk.usage) usage = chunk.usage;
      if (chunk.text) {
        if (text.length + chunk.text.length > MAX_OUTPUT_CHARS) {
          throw new AiError(
            'parse_error',
            'The provider response exceeded the maximum allowed length.',
          );
        }
        text += chunk.text;
        onDelta?.(chunk.text);
      }
    }
  };

  let reachedEof = false;
  try {
    while (!done) {
      const { done: finished, value } = await reader.read();
      if (finished) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_STREAM_BYTES) {
        throw new AiError('parse_error', 'The provider stream exceeded the maximum allowed size.');
      }

      handleEvents(decoder.push(value));
    }
    if (!done) handleEvents(decoder.flush());
  } catch (error) {
    if (error instanceof SseBufferLimitError) {
      throw new AiError('parse_error', error.message);
    }
    throw error;
  } finally {
    if (!reachedEof) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  if (!text) throw new AiError('parse_error', 'The provider stream ended without text.');
  return { text, usage };
}

export async function completeChat(
  config: ProviderConfig,
  options: CompletionOptions,
): Promise<CompletionResult> {
  if (options.signal?.aborted) {
    throw new AiError('aborted', 'The request was aborted.');
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeout = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? config.timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const secrets = [config.apiKey];

  try {
    const wantsStream = options.stream ?? false;
    const response = await fetch(chatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      headers: authHeaders(config, wantsStream ? 'text/event-stream' : 'application/json'),
      body: JSON.stringify(requestBody(config, { ...options, stream: wantsStream })),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await readTextPrefix(response, MAX_ERROR_BODY_BYTES);
      throw mapHttpStatus(response.status, detail, secrets);
    }

    const contentType = (response.headers?.get('content-type') ?? '').toLowerCase();
    if (!wantsStream || !contentType.includes('text/event-stream') || !response.body) {
      const json = await readBoundedJson(response, MAX_JSON_BODY_BYTES);
      if (json === null) {
        throw new AiError('parse_error', 'The provider returned an invalid JSON response.');
      }
      if (typeof json === 'object' && 'error' in json && (json as Record<string, unknown>).error) {
        throw new AiError(
          'provider_error',
          providerErrorMessage((json as Record<string, unknown>).error, secrets),
        );
      }
      const chunk = extractChatChunk(json);
      if (!chunk.text) {
        throw new AiError('parse_error', 'The provider response did not contain text.');
      }
      if (chunk.text.length > MAX_OUTPUT_CHARS) {
        throw new AiError(
          'parse_error',
          'The provider response exceeded the maximum allowed length.',
        );
      }
      options.onDelta?.(chunk.text);
      return { text: chunk.text, usage: chunk.usage };
    }

    const contentLength = parseContentLength(response);
    if (contentLength !== null && contentLength > MAX_STREAM_BYTES) {
      await cancelBody(response.body);
      throw new AiError('parse_error', 'The provider stream exceeded the maximum allowed size.');
    }

    return await consumeStream(response.body, options.onDelta, secrets);
  } catch (error) {
    if (options.signal?.aborted) throw new AiError('aborted', 'The request was aborted.');
    if (timedOut) throw new AiError('timeout', 'The provider did not respond in time.');
    throw asAiError(error, secrets);
  } finally {
    globalThis.clearTimeout(timeout);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

export interface ConnectionTestResult {
  latencyMs: number;
  models: number | null;
  reply: string | null;
}

export async function testProvider(config: ProviderConfig): Promise<ConnectionTestResult> {
  const started = performance.now();
  const controller = new AbortController();
  let timedOut = false;
  const timeout = globalThis.setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    Math.min(config.timeoutMs, 30_000),
  );

  try {
    const response = await fetch(modelsUrl(config.baseUrl), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });

    if (response.ok) {
      const json = (await readBoundedJson(response, MAX_JSON_BODY_BYTES)) as {
        data?: unknown;
      } | null;
      return {
        latencyMs: Math.round(performance.now() - started),
        models: Array.isArray(json?.data) ? json.data.length : null,
        reply: null,
      };
    }

    if (response.status !== 404 && response.status !== 405) {
      const detail = await readTextPrefix(response, MAX_ERROR_BODY_BYTES);
      throw mapHttpStatus(response.status, detail, [config.apiKey]);
    }
  } catch (error) {
    if (error instanceof AiError) throw asAiError(error, [config.apiKey]);
    if (timedOut) throw new AiError('timeout', 'The provider did not respond in time.');
    throw asAiError(error, [config.apiKey]);
  } finally {
    globalThis.clearTimeout(timeout);
  }

  const result = await completeChat(config, {
    messages: [{ role: 'user', content: 'ping' }],
    maxTokens: 1,
    stream: false,
    timeoutMs: Math.min(config.timeoutMs, 30_000),
  });
  return {
    latencyMs: Math.round(performance.now() - started),
    models: null,
    reply: result.text.slice(0, 40),
  };
}
