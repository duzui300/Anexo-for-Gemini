import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  completeChat,
  MAX_ERROR_BODY_BYTES,
  MAX_JSON_BODY_BYTES,
  MAX_OUTPUT_CHARS,
  MAX_SSE_BUFFER_CHARS,
  MAX_STREAM_BYTES,
  testProvider,
} from '../../src/ai/client';
import { AiError } from '../../src/ai/errors';
import type { ProviderConfig } from '../../src/ai/types';

const encoder = new TextEncoder();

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

function createStreamBody(chunks: Uint8Array[]) {
  let index = 0;
  const cancel = vi.fn(async () => {});
  const releaseLock = vi.fn();
  const body = {
    getReader() {
      return {
        async read() {
          if (index >= chunks.length) return { done: true, value: undefined };
          const value = chunks[index++];
          return { done: false, value };
        },
        cancel,
        releaseLock,
      };
    },
  };
  return {
    body,
    cancel,
    releaseLock,
    getReads: () => index,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('completeChat', () => {
  it('treats SSE content-type values case-insensitively', async () => {
    const payload = encoder.encode(
      'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n',
    );
    const { body } = createStreamBody([payload]);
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
    const payload = encoder.encode(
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
    const { body } = createStreamBody([payload]);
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

  it('sets referrerPolicy to no-referrer on fetch requests', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: createStreamBody([
        encoder.encode(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })),
      ]).body,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(completeChat(config, { messages: [], stream: false })).resolves.toEqual({
      text: 'ok',
      usage: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }),
    );
  });

  it('truncates oversized non-2xx error bodies, cancels the reader, and preserves HTTP status', async () => {
    const chunk = encoder.encode('E'.repeat(MAX_ERROR_BODY_BYTES));
    const stream = createStreamBody([chunk, chunk, chunk]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ 'content-type': 'text/plain' }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: false })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        const aiErr = error as AiError;
        expect(aiErr.code).toBe('rate_limited');
        expect(aiErr.status).toBe(429);
        return true;
      },
    );
    expect(stream.getReads()).toBe(1);
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized non-streaming JSON responses via Content-Length and cancels the body', async () => {
    const stream = createStreamBody([encoder.encode('{}')]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'application/json',
          'content-length': String(MAX_JSON_BODY_BYTES + 1),
        }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: false })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        expect((error as AiError).code).toBe('parse_error');
        return true;
      },
    );
    expect(stream.getReads()).toBe(0);
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized non-streaming JSON responses when streamed bytes exceed the cap', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const stream = createStreamBody([chunk, chunk, chunk]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: false })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        expect((error as AiError).code).toBe('parse_error');
        return true;
      },
    );
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('enforces bounded JSON checks when mock Response omits body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          choices: [{ message: { content: 'x'.repeat(MAX_JSON_BODY_BYTES) } }],
        }),
      })),
    );

    await expect(completeChat(config, { messages: [], stream: false })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        expect((error as AiError).code).toBe('parse_error');
        return true;
      },
    );
  });

  it('aborts SSE streams exceeding MAX_STREAM_BYTES and cancels the reader', async () => {
    const smallFrame = `:${'x'.repeat(16 * 1024)}\n\n`;
    const chunk = encoder.encode(smallFrame.repeat(64));
    const chunksNeeded = Math.ceil(MAX_STREAM_BYTES / chunk.byteLength) + 1;
    const stream = createStreamBody(Array.from({ length: chunksNeeded }, () => chunk));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: true })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        const aiErr = error as AiError;
        expect(aiErr.code).toBe('parse_error');
        expect(aiErr.message).toMatch(/stream exceeded/i);
        return true;
      },
    );
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('aborts SSE streams with undelimited frames exceeding MAX_SSE_BUFFER_CHARS', async () => {
    const chunk = encoder.encode('data: ' + 'a'.repeat(64 * 1024));
    const chunksNeeded = Math.ceil(MAX_SSE_BUFFER_CHARS / chunk.byteLength) + 1;
    const stream = createStreamBody(Array.from({ length: chunksNeeded }, () => chunk));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: true })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        const aiErr = error as AiError;
        expect(aiErr.code).toBe('parse_error');
        expect(aiErr.message).toMatch(/buffer limit/i);
        return true;
      },
    );
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('aborts SSE streams when accumulated output text exceeds MAX_OUTPUT_CHARS', async () => {
    const piece = 'a'.repeat(64 * 1024);
    const frame = encoder.encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
    );
    const chunksNeeded = Math.ceil(MAX_OUTPUT_CHARS / piece.length) + 1;
    const stream = createStreamBody(Array.from({ length: chunksNeeded }, () => frame));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: stream.body,
      })),
    );

    await expect(completeChat(config, { messages: [], stream: true })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AiError);
        const aiErr = error as AiError;
        expect(aiErr.code).toBe('parse_error');
        expect(aiErr.message).toMatch(/maximum allowed length/i);
        return true;
      },
    );
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('testProvider', () => {
  it('sets referrerPolicy to no-referrer on models fetch requests', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: createStreamBody([encoder.encode(JSON.stringify({ data: [{ id: 'm1' }] }))]).body,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(testProvider(config)).resolves.toMatchObject({
      models: 1,
      reply: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.com/v1/models',
      expect.objectContaining({
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }),
    );
  });

  it('truncates oversized non-2xx error bodies, cancels the reader, and preserves HTTP status', async () => {
    const chunk = encoder.encode('X'.repeat(MAX_ERROR_BODY_BYTES));
    const stream = createStreamBody([chunk, chunk]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 401,
        headers: new Headers({ 'content-type': 'text/plain' }),
        body: stream.body,
      })),
    );

    await expect(testProvider(config)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      const aiErr = error as AiError;
      expect(aiErr.code).toBe('unauthorized');
      expect(aiErr.status).toBe(401);
      return true;
    });
    expect(stream.getReads()).toBe(1);
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized JSON responses from /models and cancels the reader', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const stream = createStreamBody([chunk, chunk, chunk]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        body: stream.body,
      })),
    );

    await expect(testProvider(config)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      expect((error as AiError).code).toBe('parse_error');
      return true;
    });
    expect(stream.cancel).toHaveBeenCalledTimes(1);
  });
});
