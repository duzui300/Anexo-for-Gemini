import { describe, expect, it } from 'vitest';
import {
  baseUrlPath,
  chatCompletionsUrl,
  normalizeBaseUrl,
  permissionPattern,
} from '../../src/ai/config';

describe('normalizeBaseUrl', () => {
  it('accepts HTTPS providers and trims trailing slashes', () => {
    expect(baseUrlPath('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
  });

  it('accepts HTTP only for local hosts', () => {
    expect(normalizeBaseUrl('http://127.0.0.1:11435/v1').port).toBe('11435');
    expect(normalizeBaseUrl('http://localhost:11434/v1').hostname).toBe('localhost');
    expect(() => normalizeBaseUrl('http://example.com/v1')).toThrow(/HTTPS/);
  });

  it('rejects credentials', () => {
    expect(() => normalizeBaseUrl('https://user:pass@example.com/v1')).toThrow(/credentials/);
  });

  it('rejects gemini.google.com hosts and IPv6 loopback', () => {
    expect(() => normalizeBaseUrl('https://gemini.google.com/v1')).toThrow(/gemini\.google\.com/i);
    expect(() => normalizeBaseUrl('https://api.gemini.google.com/v1')).toThrow(
      /gemini\.google\.com/i,
    );
    expect(() => normalizeBaseUrl('http://[::1]:11434/v1')).toThrow(/HTTPS/);
  });

  it('rejects trailing-dot aliases of gemini.google.com', () => {
    expect(() => normalizeBaseUrl('https://gemini.google.com./v1')).toThrow(
      /gemini\.google\.com/i,
    );
    expect(() => normalizeBaseUrl('https://API.GEMINI.GOOGLE.COM../v1')).toThrow(
      /gemini\.google\.com/i,
    );
  });
});

describe('provider URLs', () => {
  it('builds chat completion URLs with and without a path', () => {
    expect(chatCompletionsUrl('http://127.0.0.1:11435/v1')).toBe(
      'http://127.0.0.1:11435/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://api.openai.com')).toBe(
      'https://api.openai.com/chat/completions',
    );
  });

  it('uses host-only permission patterns because match patterns cannot contain ports', () => {
    expect(permissionPattern('http://127.0.0.1:11435/v1')).toBe('http://127.0.0.1/*');
    expect(permissionPattern('https://api.openai.com/v1')).toBe('https://api.openai.com/*');
  });
});
