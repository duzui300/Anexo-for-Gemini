import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeChat } from '../../src/ai/client';
import type { ProviderConfig } from '../../src/ai/types';

const config: ProviderConfig = {
  baseUrl: 'https://example.com/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.7,
  maxOutputTokens: 100,
  timeoutMs: 5_000,
  stream: true,
  reasoningEffort: 'default',
  thinkingBudget: 0,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('completeChat', () => {
  it('treats SSE content-type values case-insensitively', async () => {
    const payload = new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n',
    );
    let sent = false;
    const body = {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: payload };
          },
          async cancel() {},
          releaseLock() {},
        };
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'Text/Event-Stream; charset=utf-8' },
        body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: true })).resolves.toMatchObject({
      text: 'hello',
    });
  });

  it('keeps reading trailing usage chunks after a finish_reason', async () => {
    const payload = new TextEncoder().encode(
      [
        'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}',
        '',
        'data: {"choices":[],"usage":{"total_tokens":9}}',
        '',
        'data: [DONE]',
        '',
        '',
      ].join('\n'),
    );
    let sent = false;
    const body = {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: payload };
          },
          async cancel() {},
          releaseLock() {},
        };
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream; charset=utf-8' },
        body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: true })).resolves.toEqual({
      text: 'hello',
      usage: { total_tokens: 9 },
    });
  });
});
