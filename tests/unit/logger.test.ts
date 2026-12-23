import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '@/platform/logger';
import { REDACTED } from '@/platform/redact';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logger secret redaction', () => {
  const methods = ['debug', 'info', 'warn', 'error'] as const;

  for (const method of methods) {
    it(`scrubs Bearer tokens, Authorization headers, and key prefixes in log.${method}`, () => {
      const spy = vi.spyOn(console, method).mockImplementation(() => {});
      const originalError = new Error(
        'Upstream failed: Authorization: Bearer sk-ant-secret12345 and AIzaSySecretKey999',
      );
      originalError.stack =
        'Error: Upstream failed: Authorization: Bearer sk-ant-secret12345\n    at fetch (client.ts:1:1)';

      log[method](
        'Request failed with Bearer tok-abc123 and gsk_secret_9876 and xai-secret_5432',
        originalError,
        { status: 500 },
      );

      expect(spy).toHaveBeenCalledTimes(1);
      const [prefix, messageArg, errorArg, metaArg] = spy.mock.calls[0] ?? [];
      expect(prefix).toBe('[Anexo]');
      expect(typeof messageArg).toBe('string');
      expect(messageArg).toContain(REDACTED);
      expect(messageArg).not.toContain('tok-abc123');
      expect(messageArg).not.toContain('gsk_secret_9876');
      expect(messageArg).not.toContain('xai-secret_5432');

      expect(errorArg).toBeInstanceOf(Error);
      const loggedError = errorArg as Error;
      expect(loggedError).not.toBe(originalError);
      expect(loggedError.message).toContain(REDACTED);
      expect(loggedError.message).not.toContain('sk-ant-secret12345');
      expect(loggedError.message).not.toContain('AIzaSySecretKey999');
      expect(loggedError.stack).toContain(REDACTED);
      expect(loggedError.stack).not.toContain('sk-ant-secret12345');

      // Caller Error instance must not be mutated.
      expect(originalError.message).toContain('sk-ant-secret12345');
      expect(metaArg).toEqual({ status: 500 });
    });
  }

  it('redacts nested Error.cause values safely', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cause = new Error('Root cause: Bearer nested-secret-token');
    const err = new Error('Wrapper failed with sk-outer-secret-1234', { cause });

    log.error(err);

    expect(spy).toHaveBeenCalledTimes(1);
    const logged = spy.mock.calls[0]?.[1] as Error;
    expect(logged.message).not.toContain('sk-outer-secret-1234');
    expect(logged.cause).toBeInstanceOf(Error);
    expect((logged.cause as Error).message).not.toContain('nested-secret-token');
    expect((logged.cause as Error).message).toContain(REDACTED);
  });
});
