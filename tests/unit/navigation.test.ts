import { describe, expect, it } from 'vitest';
import { accountPrefix, buildConversationUrl } from '../../src/gemini/navigation';

describe('Gemini navigation URLs', () => {
  it('preserves multi-account /u and brand-account /b prefixes', () => {
    expect(accountPrefix('/u/2/app/abc')).toBe('/u/2');
    expect(accountPrefix('/b/0/app/abc')).toBe('/b/0');
    expect(buildConversationUrl('new-chat', '/u/1/app/old')).toBe('/u/1/app/new-chat');
    expect(buildConversationUrl('new-chat', '/b/0/app/old')).toBe('/b/0/app/new-chat');
    expect(buildConversationUrl(null, '/b/0/app/old')).toBe('/b/0/app');
  });

  it('builds root URLs without an account prefix and encodes the id', () => {
    expect(buildConversationUrl(null, '/app/old')).toBe('/app');
    expect(buildConversationUrl('a/b', '/app/old')).toBe('/app/a%2Fb');
    expect(accountPrefix('/app/old')).toBe('');
  });
});
