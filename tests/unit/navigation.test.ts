import { afterEach, describe, expect, it } from 'vitest';
import {
  accountKeyFromPath,
  accountPrefix,
  accountPrefixFor,
  buildConversationUrl,
  buildConversationUrlForAccount,
  currentAccountKey,
} from '../../src/gemini/navigation';

afterEach(() => {
  history.replaceState({}, '', '/');
});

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

describe('Gemini account keys', () => {
  it('reads the account key from the pathname', () => {
    expect(accountKeyFromPath('/u/0/app/abc')).toBe('u/0');
    expect(accountKeyFromPath('/u/12/app')).toBe('u/12');
    expect(accountKeyFromPath('/b/0/app/abc')).toBe('b/0');
    expect(accountKeyFromPath('/b/3')).toBe('b/3');
    expect(accountKeyFromPath('/app/abc')).toBe('default');
    expect(accountKeyFromPath('/gem/gem-id/abc')).toBe('default');
    expect(accountKeyFromPath('/')).toBe('default');
    expect(accountKeyFromPath('/u/0extra/app')).toBe('default');
  });

  it('maps account keys to URL prefixes', () => {
    expect(accountPrefixFor('u/0')).toBe('/u/0');
    expect(accountPrefixFor('b/2')).toBe('/b/2');
    expect(accountPrefixFor('default')).toBe('');
    expect(accountPrefixFor(undefined)).toBe('');
    expect(accountPrefixFor(null)).toBe('');
    expect(accountPrefixFor('nope/0')).toBe('');
  });

  it('builds links for the summary account rather than the open account', () => {
    history.replaceState({}, '', '/u/0/app/current');

    expect(buildConversationUrlForAccount('conversation', 'u/1')).toBe('/u/1/app/conversation');
    expect(buildConversationUrlForAccount('conversation', 'default')).toBe('/app/conversation');
    expect(buildConversationUrlForAccount('a/b', 'b/0')).toBe('/b/0/app/a%2Fb');
    expect(buildConversationUrlForAccount(null, 'u/2')).toBe('/u/2/app');
    // Legacy summaries have no account and keep the open account prefix.
    expect(buildConversationUrlForAccount('conversation')).toBe('/u/0/app/conversation');
    expect(currentAccountKey()).toBe('u/0');
  });
});
