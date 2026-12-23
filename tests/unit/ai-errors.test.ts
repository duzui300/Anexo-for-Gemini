import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiServerMessage, ProviderConfig } from '@/ai/types';
import { REDACTED } from '@/platform/redact';

interface FakePort {
  name: string;
  sender?: { id?: string; url?: string };
  posted: AiServerMessage[];
  postMessage: (message: AiServerMessage) => void;
  disconnect: () => void;
  onMessage: { addListener: (fn: (message: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  emitMessage: (message: unknown) => void;
}

const mocks = vi.hoisted(() => ({
  onConnectListeners: [] as Array<(port: FakePort) => void>,
  getDb: vi.fn(),
  getApiKey: vi.fn(),
  permissionsContains: vi.fn(),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      onConnect: {
        addListener: (fn: (port: FakePort) => void) => {
          mocks.onConnectListeners.push(fn);
        },
      },
    },
    permissions: {
      contains: mocks.permissionsContains,
    },
  },
}));

vi.mock('@/data/db-service', () => ({
  getDb: mocks.getDb,
}));

vi.mock('@/platform/secrets', () => ({
  getApiKey: mocks.getApiKey,
}));

vi.mock('@/platform/messaging', () => ({
  isTrustedSender: () => true,
}));

import { registerAiPort } from '@/ai/background';
import { completeChat, testProvider } from '@/ai/client';
import { AiError, asAiError, errorPayload, mapHttpStatus } from '@/ai/errors';

const errorBody = (message: string) => JSON.stringify({ error: { message } });

const testConfig: ProviderConfig = {
  baseUrl: 'https://api.example.com/v1',
  model: 'test-model',
  apiKey: 'custom+secret/key=999',
  temperature: 0.2,
  maxOutputTokens: 256,
  timeoutMs: 5_000,
  stream: false,
  reasoningEffort: 'default',
  thinkingBudget: 0,
};

function createFakePort(): FakePort {
  const messageListeners: Array<(message: unknown) => void> = [];
  const port: FakePort = {
    name: 'anexo-ai',
    sender: { id: 'ext-id', url: 'https://gemini.google.com/app/test' },
    posted: [],
    postMessage(message: AiServerMessage) {
      port.posted.push(message);
    },
    disconnect() {},
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener() {},
    },
    emitMessage(message: unknown) {
      for (const listener of messageListeners) listener(message);
    },
  };
  return port;
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mocks.onConnectListeners.length = 0;
  mocks.getDb.mockReset();
  mocks.getApiKey.mockReset();
  mocks.permissionsContains.mockReset();

  mocks.getDb.mockResolvedValue({
    settings: {
      ai: {
        enabled: true,
        preset: 'openai',
        baseUrl: 'https://api.example.com/v1',
        model: 'test-model',
        utilityModel: '',
        reasoningEffort: 'default',
        thinkingBudget: 0,
        temperature: 0.2,
        maxOutputTokens: 256,
        timeoutMs: 5_000,
        stream: false,
        keyStorage: 'device',
        keyHint: 'cus...999',
        consentAt: 1,
      },
    },
  });
  mocks.getApiKey.mockResolvedValue(testConfig.apiKey);
  mocks.permissionsContains.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mapHttpStatus', () => {
  it('maps authentication and permission failures', () => {
    expect(mapHttpStatus(401, errorBody('Invalid API key')).code).toBe('unauthorized');
    expect(mapHttpStatus(403, errorBody('Forbidden')).code).toBe('forbidden');
  });

  it('maps missing models and rate limits', () => {
    expect(mapHttpStatus(404, errorBody('Model not found')).code).toBe('model_not_found');
    const limited = mapHttpStatus(429, errorBody('Rate limit reached'));
    expect(limited.code).toBe('rate_limited');
    expect(limited.message).toBe('Rate limit reached');
  });

  it('distinguishes context overflow from other invalid requests', () => {
    expect(
      mapHttpStatus(400, errorBody('This model maximum context length is 8192 tokens')).code,
    ).toBe('context_too_long');
    expect(mapHttpStatus(422, errorBody('Invalid field')).code).toBe('invalid_request');
  });

  it('falls back to provider errors for server failures', () => {
    const failure = mapHttpStatus(503, 'Service unavailable');
    expect(failure.code).toBe('provider_error');
    expect(failure.message).toContain('Service unavailable');
  });

  it('redacts exact keys, URL-encoded keys, auth headers, and prefixes before the 800-char slice', () => {
    const secret = 'custom+secret/key=boundary1234567890';
    const encoded = encodeURIComponent(secret);
    // Place the secret straddling the 800-char truncation boundary.
    const prefix = 'x'.repeat(790);
    const detail = `${prefix}${secret} tail`;
    const err = mapHttpStatus(500, detail, [secret]);
    expect(err.code).toBe('provider_error');
    expect(err.message).not.toContain('custom+secret');
    expect(err.message).not.toContain('boundary1234');

    const authDetail = JSON.stringify({
      headers: { Authorization: `Bearer ${secret}` },
      error: {
        message: `Key ${encoded} and sk-ant-api03-leak999 and AIzaSyLeakKey123 rejected`,
      },
    });
    const authErr = mapHttpStatus(401, authDetail, [secret]);
    expect(authErr.code).toBe('unauthorized');
    expect(authErr.message).not.toContain(secret);
    expect(authErr.message).not.toContain(encoded);
    expect(authErr.message).not.toContain('sk-ant-api03-leak999');
    expect(authErr.message).not.toContain('AIzaSyLeakKey123');
    expect(authErr.message).toContain(REDACTED);
  });
});

describe('asAiError and errorPayload', () => {
  it('redacts AiError, AbortError, TimeoutError, generic Error, and non-Error values', () => {
    const secret = 'my-secret-api-key-9876';

    const aiErr = asAiError(new AiError('provider_error', `Echoed ${secret}`), [secret]);
    expect(aiErr.code).toBe('provider_error');
    expect(aiErr.message).toBe(`Echoed ${REDACTED}`);

    const abortErr = asAiError(
      Object.assign(new Error(`Aborted with Bearer tok-12345`), { name: 'AbortError' }),
    );
    expect(abortErr.code).toBe('aborted');
    expect(abortErr.message).toBe(`Aborted with Bearer ${REDACTED}`);

    const timeoutErr = asAiError(
      Object.assign(new Error(`Timed out using gsk_secret_1234`), { name: 'TimeoutError' }),
    );
    expect(timeoutErr.code).toBe('timeout');
    expect(timeoutErr.message).toBe(`Timed out using ${REDACTED}`);

    const netErr = asAiError(new Error(`Authorization: Basic dXNlcjpwYXNz failed`));
    expect(netErr.code).toBe('network');
    expect(netErr.message).toBe(`Authorization: ${REDACTED} failed`);

    const stringErr = asAiError(`Raw failure with xai-secret-5555`);
    expect(stringErr.code).toBe('provider_error');
    expect(stringErr.message).toBe(`Raw failure with ${REDACTED}`);
  });

  it('redacts secrets before the 500-char slice in errorPayload so partial keys never leak', () => {
    const secret = 'very-sensitive-key-straddling-500-boundary';
    const padding = 'a'.repeat(492);
    const payload = errorPayload(new Error(`${padding}${secret}`), [secret]);

    expect(payload.code).toBe('network');
    expect(payload.message.length).toBeLessThanOrEqual(500);
    expect(payload.message).not.toContain('very-sen');
    expect(payload.message).not.toContain(secret);
    expect(payload.message).toBe(`${padding}${REDACTED}`.slice(0, 500));
  });
});

describe('client error redaction (completeChat and testProvider)', () => {
  it('redacts HTTP error bodies in completeChat', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        text: async () =>
          JSON.stringify({
            error: {
              message: `Proxy echoed Authorization: Bearer ${testConfig.apiKey} and sk-live-99999`,
            },
          }),
      })),
    );

    await expect(
      completeChat(testConfig, { messages: [{ role: 'user', content: 'hi' }], stream: false }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      const aiErr = error as AiError;
      expect(aiErr.code).toBe('provider_error');
      expect(aiErr.message).not.toContain(testConfig.apiKey);
      expect(aiErr.message).not.toContain('sk-live-99999');
      expect(aiErr.message).toContain(REDACTED);
      return true;
    });
  });

  it('redacts non-streaming JSON error objects in completeChat', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          error: {
            message: `Bad key ${encodeURIComponent(testConfig.apiKey)} with Bearer tok-json-123`,
          },
        }),
      })),
    );

    await expect(
      completeChat(testConfig, { messages: [{ role: 'user', content: 'hi' }], stream: false }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      const aiErr = error as AiError;
      expect(aiErr.code).toBe('provider_error');
      expect(aiErr.message).not.toContain(testConfig.apiKey);
      expect(aiErr.message).not.toContain(encodeURIComponent(testConfig.apiKey));
      expect(aiErr.message).not.toContain('tok-json-123');
      expect(aiErr.message).toContain(REDACTED);
      return true;
    });
  });

  it('redacts SSE record.error frames in consumeStream', async () => {
    const ssePayload = new TextEncoder().encode(
      `data: ${JSON.stringify({ error: { message: `Stream failed for ${testConfig.apiKey} and Bearer sse-tok-777` } })}\n\n`,
    );
    let sent = false;
    const body = {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: ssePayload };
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

    await expect(
      completeChat(testConfig, { messages: [{ role: 'user', content: 'hi' }], stream: true }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      const aiErr = error as AiError;
      expect(aiErr.code).toBe('provider_error');
      expect(aiErr.message).not.toContain(testConfig.apiKey);
      expect(aiErr.message).not.toContain('sse-tok-777');
      expect(aiErr.message).toContain(REDACTED);
      return true;
    });
  });

  it('redacts HTTP error bodies in testProvider', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 401,
        text: async () =>
          JSON.stringify({
            error: {
              message: `Invalid key ${testConfig.apiKey} (Authorization: Bearer proxy-token-42)`,
            },
          }),
      })),
    );

    await expect(testProvider(testConfig)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiError);
      const aiErr = error as AiError;
      expect(aiErr.code).toBe('unauthorized');
      expect(aiErr.message).not.toContain(testConfig.apiKey);
      expect(aiErr.message).not.toContain('proxy-token-42');
      expect(aiErr.message).toContain(REDACTED);
      return true;
    });
  });
});

describe('background port auth error handling', () => {
  it('returns static safe guidance messages for unauthorized and forbidden errors', async () => {
    registerAiPort({ maxInFlightPerPort: 4, maxInFlightGlobal: 4, maxRequestsPerWindow: 20 });
    const listener = mocks.onConnectListeners[mocks.onConnectListeners.length - 1]!;
    const port = createFakePort();
    listener(port);

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
          text: async () => `Raw 401 body echoing ${testConfig.apiKey} and Bearer raw-auth-401`,
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 403,
          text: async () => `Raw 403 body echoing ${testConfig.apiKey} and sk-ant-raw-403`,
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          text: async () =>
            JSON.stringify({
              error: {
                message: `Upstream 500 echoed ${testConfig.apiKey} and Bearer proxy-500-tok`,
              },
            }),
        }),
    );

    const request = { kind: 'followups' as const, context: 'User: Hello\nAssistant: Hi' };
    port.emitMessage({ type: 'start', requestId: 'req-401', request });
    port.emitMessage({ type: 'start', requestId: 'req-403', request });
    port.emitMessage({ type: 'start', requestId: 'req-500', request });

    await flushMicrotasks();

    const err401 = port.posted.find((m) => m.type === 'error' && m.requestId === 'req-401');
    expect(err401).toEqual({
      type: 'error',
      requestId: 'req-401',
      code: 'unauthorized',
      message: 'Authentication failed. Check your AI provider API key in Options.',
    });

    const err403 = port.posted.find((m) => m.type === 'error' && m.requestId === 'req-403');
    expect(err403).toEqual({
      type: 'error',
      requestId: 'req-403',
      code: 'forbidden',
      message: 'Access denied by the AI provider. Check your API key and permissions in Options.',
    });

    const err500 = port.posted.find((m) => m.type === 'error' && m.requestId === 'req-500');
    expect(err500?.type).toBe('error');
    if (err500?.type === 'error') {
      expect(err500.code).toBe('provider_error');
      expect(err500.message).toContain('Upstream 500 echoed');
      expect(err500.message).toContain(REDACTED);
      expect(err500.message).not.toContain(testConfig.apiKey);
      expect(err500.message).not.toContain('proxy-500-tok');
    }
  });
});
