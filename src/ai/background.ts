import { browser } from 'wxt/browser';
import { getDb } from '@/data/db-service';
import { isTrustedSender } from '@/platform/messaging';
import { getApiKey } from '@/platform/secrets';
import type { SenderInfo } from '@/types/messages';
import { completeChat, testProvider, type ConnectionTestResult } from './client';
import { buildProviderConfig, permissionPattern } from './config';
import { AiError, type AiErrorCode, errorPayload } from './errors';
import { buildPrompt } from './prompts';
import { AiClientMessageSchema, extractStartRequestId } from './schema';
import type { AiSemanticRequest, AiServerMessage } from './types';

export interface AiPortLimits {
  maxInFlightPerPort: number;
  maxInFlightGlobal: number;
  maxRequestsPerWindow: number;
  windowMs: number;
  now?: () => number;
}

export const DEFAULT_AI_PORT_LIMITS: Readonly<Omit<AiPortLimits, 'now'>> = {
  maxInFlightPerPort: 2,
  maxInFlightGlobal: 4,
  maxRequestsPerWindow: 20,
  windowMs: 60_000,
};

interface ActiveRequestEntry {
  controller: AbortController;
  release: () => void;
}

function postMessageSafe(
  port: { postMessage: (message: AiServerMessage) => void },
  message: AiServerMessage,
): void {
  try {
    port.postMessage(message);
  } catch {
    // The tab or port is gone.
  }
}

class AiRequestLimiter {
  private readonly maxInFlightPerPort: number;
  private readonly maxInFlightGlobal: number;
  private readonly maxRequestsPerWindow: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private globalInFlight = 0;
  private readonly requestTimestamps: number[] = [];

  constructor(options?: Partial<AiPortLimits>) {
    this.maxInFlightPerPort =
      options?.maxInFlightPerPort ?? DEFAULT_AI_PORT_LIMITS.maxInFlightPerPort;
    this.maxInFlightGlobal = options?.maxInFlightGlobal ?? DEFAULT_AI_PORT_LIMITS.maxInFlightGlobal;
    this.maxRequestsPerWindow =
      options?.maxRequestsPerWindow ?? DEFAULT_AI_PORT_LIMITS.maxRequestsPerWindow;
    this.windowMs = options?.windowMs ?? DEFAULT_AI_PORT_LIMITS.windowMs;
    this.now = options?.now ?? (() => Date.now());
  }

  private pruneWindow(currentTime: number): void {
    const cutoff = currentTime - this.windowMs;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0]! <= cutoff) {
      this.requestTimestamps.shift();
    }
  }

  checkLimits(portInFlight: number, replacingExisting: boolean): string | null {
    const currentTime = this.now();
    this.pruneWindow(currentTime);

    if (this.requestTimestamps.length >= this.maxRequestsPerWindow) {
      return 'Too many AI requests. Please wait a moment and try again.';
    }

    const effectivePortInFlight = portInFlight - (replacingExisting ? 1 : 0);
    if (effectivePortInFlight >= this.maxInFlightPerPort) {
      return 'Too many concurrent AI requests on this connection.';
    }

    const effectiveGlobalInFlight = this.globalInFlight - (replacingExisting ? 1 : 0);
    if (effectiveGlobalInFlight >= this.maxInFlightGlobal) {
      return 'Too many concurrent AI requests. Please wait for an active request to finish.';
    }

    return null;
  }

  acquire(onRelease: () => void): () => void {
    this.requestTimestamps.push(this.now());
    this.globalInFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.globalInFlight = Math.max(0, this.globalInFlight - 1);
      onRelease();
    };
  }
}

async function resolveProvider(requestKind?: AiSemanticRequest['kind'], requireEnabled = true) {
  const db = await getDb();
  const ai = db.settings.ai;
  if (requireEnabled && !ai.enabled) {
    throw new AiError('not_configured', 'Enable AI in Options.');
  }
  const key = (await getApiKey(ai.keyStorage)) ?? '';
  const config = buildProviderConfig(ai, key);
  if (requestKind === 'followups' && ai.utilityModel.trim()) {
    config.model = ai.utilityModel.trim();
  }
  permissionPattern(config.baseUrl);
  return config;
}

async function ensureHostPermission(config: { baseUrl: string }): Promise<void> {
  const pattern = permissionPattern(config.baseUrl);
  const granted = await browser.permissions.contains({ origins: [pattern] });
  if (!granted) {
    throw new AiError(
      'host_permission_required',
      `Grant Anexo access to ${pattern} from the Options page.`,
    );
  }
}

export async function testAiConnection(): Promise<ConnectionTestResult> {
  const config = await resolveProvider(undefined, false);
  await ensureHostPermission(config);
  return testProvider(config);
}

const AUTH_PORT_ERROR_MESSAGES: Partial<Record<AiErrorCode, string>> = {
  unauthorized: 'Authentication failed. Check your AI provider API key in Options.',
  forbidden: 'Access denied by the AI provider. Check your API key and permissions in Options.',
};

async function runRequest(
  port: { postMessage: (message: AiServerMessage) => void },
  requestId: string,
  request: AiSemanticRequest,
  controller: AbortController,
): Promise<void> {
  const post = (message: AiServerMessage) => postMessageSafe(port, message);
  let apiKey: string | undefined;

  try {
    const config = await resolveProvider(request.kind);
    apiKey = config.apiKey;
    await ensureHostPermission(config);
    const prompt = buildPrompt(request);

    await completeChat(config, {
      messages: prompt.messages,
      maxTokens: Math.min(prompt.maxTokens, config.maxOutputTokens),
      stream: config.stream,
      signal: controller.signal,
      timeoutMs: config.timeoutMs,
      onDelta: (text) => post({ type: 'delta', requestId, text }),
    }).then((result) => {
      post({ type: 'done', requestId, text: result.text });
    });
  } catch (error) {
    const payload = errorPayload(error, apiKey ? [apiKey] : undefined);
    const message = AUTH_PORT_ERROR_MESSAGES[payload.code] ?? payload.message;
    post({ type: 'error', requestId, code: payload.code, message });
  }
}

export function registerAiPort(limits?: Partial<AiPortLimits>): void {
  const limiter = new AiRequestLimiter(limits);

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'anexo-ai') return;
    if (!port.sender || !isTrustedSender(port.sender as SenderInfo)) {
      port.disconnect();
      return;
    }

    const activeRequests = new Map<string, ActiveRequestEntry>();

    port.onMessage.addListener((message: unknown) => {
      const parsed = AiClientMessageSchema.safeParse(message);
      if (!parsed.success) {
        const requestId = extractStartRequestId(message);
        if (requestId) {
          postMessageSafe(port, {
            type: 'error',
            requestId,
            code: 'invalid_request',
            message: 'Invalid AI request payload.',
          });
        }
        return;
      }

      if (parsed.data.type === 'cancel') {
        const existing = activeRequests.get(parsed.data.requestId);
        if (existing) {
          existing.controller.abort();
          existing.release();
        }
        return;
      }

      const { requestId, request } = parsed.data;
      const existing = activeRequests.get(requestId);
      const limitMessage = limiter.checkLimits(activeRequests.size, existing !== undefined);
      if (limitMessage !== null) {
        postMessageSafe(port, {
          type: 'error',
          requestId,
          code: 'rate_limited',
          message: limitMessage,
        });
        return;
      }

      if (existing) {
        existing.controller.abort();
        existing.release();
      }

      const controller = new AbortController();
      const entry: ActiveRequestEntry = {
        controller,
        release: () => {},
      };
      entry.release = limiter.acquire(() => {
        if (activeRequests.get(requestId) === entry) {
          activeRequests.delete(requestId);
        }
      });
      activeRequests.set(requestId, entry);

      void runRequest(port, requestId, request, controller).finally(() => {
        entry.release();
      });
    });

    port.onDisconnect.addListener(() => {
      for (const entry of [...activeRequests.values()]) {
        entry.controller.abort();
        entry.release();
      }
      activeRequests.clear();
    });
  });
}
