import { redactSecrets } from '@/platform/redact';

export type AiErrorCode =
  | 'not_configured'
  | 'host_permission_required'
  | 'unauthorized'
  | 'forbidden'
  | 'model_not_found'
  | 'rate_limited'
  | 'context_too_long'
  | 'invalid_request'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'provider_error'
  | 'parse_error';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly status: number | undefined;

  constructor(code: AiErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.status = status;
  }
}

export function asAiError(
  error: unknown,
  secrets?: readonly (string | null | undefined)[],
): AiError {
  if (error instanceof AiError) {
    const redacted = redactSecrets(error.message, secrets);
    return redacted === error.message ? error : new AiError(error.code, redacted, error.status);
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return new AiError(
        error.name === 'TimeoutError' ? 'timeout' : 'aborted',
        redactSecrets(error.message || 'Request was aborted.', secrets),
      );
    }
    return new AiError('network', redactSecrets(error.message, secrets));
  }
  return new AiError('provider_error', redactSecrets(String(error), secrets));
}

export function errorPayload(
  error: unknown,
  secrets?: readonly (string | null | undefined)[],
): { code: AiErrorCode; message: string } {
  const aiError = asAiError(error, secrets);
  return { code: aiError.code, message: aiError.message.slice(0, 500) };
}

export function mapHttpStatus(
  status: number,
  detail: string,
  secrets?: readonly (string | null | undefined)[],
): AiError {
  const body = redactSecrets(detail, secrets).slice(0, 800);
  const message = extractProviderMessage(body) ?? `Provider returned HTTP ${status}.`;

  if (status === 401) return new AiError('unauthorized', message, status);
  if (status === 403) return new AiError('forbidden', message, status);
  if (status === 404) return new AiError('model_not_found', message, status);
  if (status === 429) return new AiError('rate_limited', message, status);
  if (status === 400 || status === 422) {
    if (/context|too many tokens|maximum.*tokens|token limit/i.test(body)) {
      return new AiError('context_too_long', message, status);
    }
    return new AiError('invalid_request', message, status);
  }
  return new AiError('provider_error', message, status);
}

function extractProviderMessage(body: string): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown } | string;
      message?: unknown;
      detail?: unknown;
    };
    if (typeof parsed.error === 'string') return parsed.error.slice(0, 500);
    if (parsed.error && typeof parsed.error.message === 'string') {
      return parsed.error.message.slice(0, 500);
    }
    if (typeof parsed.message === 'string') return parsed.message.slice(0, 500);
    if (typeof parsed.detail === 'string') return parsed.detail.slice(0, 500);
  } catch {
    // Not JSON.
  }
  return body.trim().slice(0, 500) || null;
}
