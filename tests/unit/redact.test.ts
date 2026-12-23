import { describe, expect, it } from 'vitest';
import { REDACTED, redactSecrets } from '@/platform/redact';

describe('redactSecrets', () => {
  it('replaces exact active secrets and their URL-encoded forms', () => {
    const rawKey = 'my+secret/key=with:chars$123';
    const encodedKey = encodeURIComponent(rawKey);
    const input = `Upstream rejected key=${encodedKey} (raw: ${rawKey})`;

    const output = redactSecrets(input, [rawKey]);
    expect(output).not.toContain(rawKey);
    expect(output).not.toContain(encodedKey);
    expect(output).toBe(`Upstream rejected key=${REDACTED} (raw: ${REDACTED})`);
  });

  it('ignores empty, whitespace-only, null, and undefined secrets', () => {
    const input = 'Normal provider error message';
    expect(redactSecrets(input, ['', '   ', null, undefined])).toBe(input);
    expect(redactSecrets('', ['sk-secret1234'])).toBe('');
  });

  it('scrubs Bearer tokens case-insensitively', () => {
    expect(redactSecrets('Header: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def failed')).toBe(
      `Header: Bearer ${REDACTED} failed`,
    );
    expect(redactSecrets('Rejected bearer opaque_token_999')).toBe(`Rejected bearer ${REDACTED}`);
  });

  it('scrubs Authorization header values in unquoted and JSON-quoted forms', () => {
    expect(redactSecrets('Authorization: Bearer super-secret-tok')).toBe(
      `Authorization: ${REDACTED}`,
    );
    expect(redactSecrets('authorization: Basic dXNlcjpwYXNz')).toBe(`authorization: ${REDACTED}`);
    expect(redactSecrets('Authorization=custom_token_value; retry=false')).toBe(
      `Authorization=${REDACTED}; retry=false`,
    );

    const jsonInput = JSON.stringify({
      headers: { Authorization: 'Bearer secret-value-123' },
      error: { message: 'Upstream failed' },
    });
    const jsonOutput = redactSecrets(jsonInput);
    expect(jsonOutput).not.toContain('secret-value-123');
    expect(() => JSON.parse(jsonOutput)).not.toThrow();
    expect(JSON.parse(jsonOutput)).toEqual({
      headers: { Authorization: REDACTED },
      error: { message: 'Upstream failed' },
    });

    expect(redactSecrets("{'Authorization': 'Token abcdef12345'}")).toBe(
      `{'Authorization': '${REDACTED}'}`,
    );
  });

  it('scrubs common provider key prefixes without false positives on normal words', () => {
    const input = [
      'openai=sk-proj-abc123XYZ',
      'anthropic=sk-ant-api03-secret987',
      'google=AIzaSyD1234567890abcdef',
      'groq=gsk_1234567890abcdef',
      'xai=xai-1234567890abcdef',
    ].join(' ');

    const output = redactSecrets(input);
    expect(output).toBe(
      `openai=${REDACTED} anthropic=${REDACTED} google=${REDACTED} groq=${REDACTED} xai=${REDACTED}`,
    );

    // Words ending in "sk-" must not be falsely redacted.
    const benign = 'disk-space and task-runner and mask-image are fine.';
    expect(redactSecrets(benign)).toBe(benign);
  });

  it('is idempotent when applied multiple times', () => {
    const input =
      'Authorization: Bearer sk-test-secret-1234 and bearer tok-999 and "Authorization": "Basic xyz"';
    const once = redactSecrets(input, ['sk-test-secret-1234']);
    const twice = redactSecrets(once, ['sk-test-secret-1234']);
    expect(twice).toBe(once);
    expect(once).not.toContain('sk-test-secret-1234');
    expect(once).not.toContain('tok-999');
    expect(once).not.toContain('xyz');
  });

  it('runs in linear time without catastrophic backtracking on large adversarial inputs', () => {
    const adversarial =
      `Authorization: ${' '.repeat(50_000)}\n` +
      `Bearer ${'a'.repeat(50_000)}\n` +
      `sk-${'x'.repeat(50_000)}`;

    const started = performance.now();
    const output = redactSecrets(adversarial);
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(250);
    expect(output).not.toContain('a'.repeat(100));
    expect(output).not.toContain('x'.repeat(100));
  });
});
