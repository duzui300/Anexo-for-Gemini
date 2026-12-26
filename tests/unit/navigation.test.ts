import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountKeyFromPath,
  accountPrefix,
  accountPrefixFor,
  buildConversationUrl,
  buildConversationUrlForAccount,
  currentAccountKey,
  onLocationChange,
} from '../../src/gemini/navigation';

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', {
    value: hidden,
    configurable: true,
  });
}

afterEach(() => {
  setDocumentHidden(false);
  vi.useRealTimers();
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

  it('builds /gem/<gemId>/<id> and /share/<id> URLs with prefixes and percent-encoding', () => {
    expect(buildConversationUrl('chat-1', '/app/old', { routeKind: 'gem', gemId: 'gem-1' })).toBe(
      '/gem/gem-1/chat-1',
    );
    expect(
      buildConversationUrl('chat-1', '/u/2/gem/old/id', { routeKind: 'gem', gemId: 'gem-1' }),
    ).toBe('/u/2/gem/gem-1/chat-1');
    expect(
      buildConversationUrl('a/b', '/b/1/app/old', { routeKind: 'gem', gemId: 'gem/one' }),
    ).toBe('/b/1/gem/gem%2Fone/a%2Fb');
    expect(buildConversationUrl('share-1', '/app/old', { routeKind: 'share' })).toBe(
      '/share/share-1',
    );
    expect(buildConversationUrl('a/b', '/u/3/share/old', { routeKind: 'share' })).toBe(
      '/u/3/share/a%2Fb',
    );
    expect(buildConversationUrl('share-2', '/b/0/app/old', { routeKind: 'share' })).toBe(
      '/b/0/share/share-2',
    );
  });

  it('falls back to /app/<id> when Gem route lacks gemId and keeps empty-ID /app behavior', () => {
    expect(buildConversationUrl('chat-1', '/u/1/app/old', { routeKind: 'gem' })).toBe(
      '/u/1/app/chat-1',
    );
    expect(buildConversationUrl('chat-1', '/b/0/app/old', { routeKind: 'gem', gemId: null })).toBe(
      '/b/0/app/chat-1',
    );
    expect(buildConversationUrl('chat-1', '/app/old', { routeKind: 'gem', gemId: '' })).toBe(
      '/app/chat-1',
    );
    expect(buildConversationUrl('', '/u/1/gem/g/id', { routeKind: 'gem', gemId: 'g' })).toBe(
      '/u/1/app',
    );
    expect(buildConversationUrl(null, '/b/0/share/id', { routeKind: 'share' })).toBe('/b/0/app');
  });
});

describe('Gemini account keys', () => {
  it('reads the account key from the pathname and canonicalizes bare paths to u/0', () => {
    expect(accountKeyFromPath('/u/0/app/abc')).toBe('u/0');
    expect(accountKeyFromPath('/u/12/app')).toBe('u/12');
    expect(accountKeyFromPath('/b/0/app/abc')).toBe('b/0');
    expect(accountKeyFromPath('/b/3')).toBe('b/3');
    expect(accountKeyFromPath('/app/abc')).toBe('u/0');
    expect(accountKeyFromPath('/gem/gem-id/abc')).toBe('u/0');
    expect(accountKeyFromPath('/share/share-id')).toBe('u/0');
    expect(accountKeyFromPath('/')).toBe('u/0');
    expect(accountKeyFromPath('/u/0extra/app')).toBe('u/0');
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

    expect(buildConversationUrlForAccount('conversation', 'u/0')).toBe('/u/0/app/conversation');
    expect(buildConversationUrlForAccount('conversation', 'u/1')).toBe('/u/1/app/conversation');
    expect(buildConversationUrlForAccount('conversation', 'default')).toBe('/app/conversation');
    expect(buildConversationUrlForAccount('a/b', 'b/0')).toBe('/b/0/app/a%2Fb');
    expect(buildConversationUrlForAccount(null, 'u/2')).toBe('/u/2/app');
    // Legacy summaries have no account and keep the open account prefix.
    expect(buildConversationUrlForAccount('conversation')).toBe('/u/0/app/conversation');
    expect(currentAccountKey()).toBe('u/0');

    // Bare primary-account pages keep relative URLs for u/0 while still resolving currentAccountKey() to u/0.
    history.replaceState({}, '', '/app/current');
    expect(currentAccountKey()).toBe('u/0');
    expect(buildConversationUrl('abc', '/app/old')).toBe('/app/abc');
    expect(buildConversationUrlForAccount('abc')).toBe('/app/abc');
    expect(buildConversationUrlForAccount('abc', 'u/0')).toBe('/app/abc');
    expect(
      buildConversationUrlForAccount('conv-1', 'u/0', { routeKind: 'gem', gemId: 'my-gem' }),
    ).toBe('/gem/my-gem/conv-1');
    expect(buildConversationUrlForAccount('conv-1', 'u/0', { routeKind: 'share' })).toBe(
      '/share/conv-1',
    );
    expect(buildConversationUrlForAccount('abc', 'u/1')).toBe('/u/1/app/abc');

    // Cross-account links from /u/1 to u/0 still include the explicit /u/0 prefix.
    history.replaceState({}, '', '/u/1/app/current');
    expect(buildConversationUrlForAccount('abc', 'u/0')).toBe('/u/0/app/abc');
  });

  it('preserves Gem and Share routes across account prefixes and legacy fallbacks', () => {
    history.replaceState({}, '', '/u/2/app/current');

    expect(
      buildConversationUrlForAccount('chat-1', 'u/1', { routeKind: 'gem', gemId: 'gem-1' }),
    ).toBe('/u/1/gem/gem-1/chat-1');
    expect(
      buildConversationUrlForAccount('a/b', 'b/0', { routeKind: 'gem', gemId: 'my/gem' }),
    ).toBe('/b/0/gem/my%2Fgem/a%2Fb');
    expect(
      buildConversationUrlForAccount('chat-1', 'default', { routeKind: 'gem', gemId: 'gem-1' }),
    ).toBe('/gem/gem-1/chat-1');
    expect(
      buildConversationUrlForAccount('chat-1', undefined, { routeKind: 'gem', gemId: 'gem-1' }),
    ).toBe('/u/2/gem/gem-1/chat-1');
    expect(buildConversationUrlForAccount('share-1', 'u/1', { routeKind: 'share' })).toBe(
      '/u/1/share/share-1',
    );
    expect(buildConversationUrlForAccount('share/1', 'b/0', { routeKind: 'share' })).toBe(
      '/b/0/share/share%2F1',
    );
    expect(buildConversationUrlForAccount('share-1', 'default', { routeKind: 'share' })).toBe(
      '/share/share-1',
    );
    // Legacy or missing gemId falls back to /app/<id>.
    expect(buildConversationUrlForAccount('chat-1', 'u/1', { routeKind: 'gem' })).toBe(
      '/u/1/app/chat-1',
    );
    expect(buildConversationUrlForAccount('chat-1', 'u/1', {})).toBe('/u/1/app/chat-1');
    expect(buildConversationUrlForAccount(null, 'b/0', { routeKind: 'gem', gemId: 'gem-1' })).toBe(
      '/b/0/app',
    );
  });
});

describe('onLocationChange', () => {
  it('notifies listeners on popstate and wxt:locationchange and stops after unsubscribe', () => {
    history.replaceState({}, '', '/app/start');
    const seen: Array<{ next: string; previous: string }> = [];
    const unsubscribe = onLocationChange((next, previous) => {
      seen.push({ next: next.pathname, previous: previous.pathname });
    });

    history.pushState({}, '', '/u/1/app/next');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(seen).toEqual([{ next: '/u/1/app/next', previous: '/app/start' }]);

    history.pushState({}, '', '/gem/g1/chat-2');
    window.dispatchEvent(new CustomEvent('wxt:locationchange'));
    expect(seen).toEqual([
      { next: '/u/1/app/next', previous: '/app/start' },
      { next: '/gem/g1/chat-2', previous: '/u/1/app/next' },
    ]);

    // Duplicate event without URL change does not fire again.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(seen).toHaveLength(2);

    unsubscribe();
    history.pushState({}, '', '/share/after-unsub');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(seen).toHaveLength(2);
  });

  it('polls for pushState changes and pauses/resumes polling on visibilitychange', () => {
    vi.useFakeTimers();
    history.replaceState({}, '', '/app/initial');
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    const unsubA = onLocationChange(listenerA);
    const unsubB = onLocationChange(listenerB);

    history.pushState({}, '', '/app/polled');
    vi.advanceTimersByTime(300);

    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(1);
    expect(listenerA.mock.calls[0]?.[0].pathname).toBe('/app/polled');
    expect(listenerA.mock.calls[0]?.[1].pathname).toBe('/app/initial');

    // Hiding the document stops the interval poll.
    setDocumentHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));

    history.pushState({}, '', '/app/while-hidden');
    vi.advanceTimersByTime(1_000);
    expect(listenerA).toHaveBeenCalledTimes(1);

    // Becoming visible immediately checks location and resumes polling.
    setDocumentHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(listenerA).toHaveBeenCalledTimes(2);
    expect(listenerA.mock.calls[1]?.[0].pathname).toBe('/app/while-hidden');

    unsubA();
    history.pushState({}, '', '/app/only-b');
    vi.advanceTimersByTime(300);
    expect(listenerA).toHaveBeenCalledTimes(2);
    expect(listenerB).toHaveBeenCalledTimes(3);

    unsubB();
    history.pushState({}, '', '/app/none');
    vi.advanceTimersByTime(600);
    expect(listenerB).toHaveBeenCalledTimes(3);
  });
});
