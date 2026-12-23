import { afterEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  return {
    store,
    local: {
      get: vi.fn(async (key?: string | string[] | null) => {
        if (typeof key === 'string') {
          return key in store ? { [key]: structuredClone(store[key]) } : {};
        }
        return structuredClone(store);
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store[k] = structuredClone(v);
      }),
      remove: vi.fn(async (key: string | string[]) => {
        for (const k of Array.isArray(key) ? key : [key]) delete store[k];
      }),
    },
  };
});

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: mockState.local,
    },
  },
}));

import {
  cachedConversationAccount,
  cachedConversationRoute,
  cachedConversationSummaries,
  clearConversationCache,
  forgetConversations,
  mergeCachedSummaries,
  rememberConversations,
  retainConversations,
} from '../../src/gemini/conversation-cache';
import type { ConversationSummary } from '../../src/types/conversation';

function summary(id: string, title: string): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

describe('mergeCachedSummaries', () => {
  it('keeps live order and appends cached conversations once', () => {
    const live = [summary('a', 'Live A'), summary('b', 'Live B')];
    const cached = [summary('b', 'Stale B'), summary('c', 'Cached C')];

    const merged = mergeCachedSummaries(live, cached);
    expect(merged.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(merged[1]?.title).toBe('Live B');
  });

  it('returns the live list when the cache is empty', () => {
    const live = [summary('a', 'A')];
    expect(mergeCachedSummaries(live, [])).toEqual(live);
  });

  it('returns cached conversations when the sidebar renders none', () => {
    const cached = [summary('a', 'A'), summary('b', 'B')];
    expect(mergeCachedSummaries([], cached).map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('fills a blank live title from the cached title', () => {
    const live = [summary('a', ''), summary('b', 'Live B')];
    const cached = [summary('a', 'Cached A')];

    const merged = mergeCachedSummaries(live, cached);
    expect(merged.map((item) => item.id)).toEqual(['a', 'b']);
    expect(merged[0]?.title).toBe('Cached A');
    expect(merged[1]?.title).toBe('Live B');
  });

  it('preserves cached routeKind and gizmoId when live rows have only jslog', () => {
    const live = [summary('gem-chat', 'Gem Live'), summary('share-chat', 'Share Live')];
    const cached: ConversationSummary[] = [
      { ...summary('gem-chat', 'Gem Cached'), routeKind: 'gem', gizmoId: 'my-gem' },
      { ...summary('share-chat', 'Share Cached'), routeKind: 'share', gizmoId: null },
    ];

    const merged = mergeCachedSummaries(live, cached);
    expect(merged[0]).toMatchObject({
      id: 'gem-chat',
      title: 'Gem Live',
      routeKind: 'gem',
      gizmoId: 'my-gem',
    });
    expect(merged[1]).toMatchObject({
      id: 'share-chat',
      title: 'Share Live',
      routeKind: 'share',
      gizmoId: null,
    });
  });
});

describe('forgetConversations and retainConversations', () => {
  function seedStorage(initial: Record<string, unknown> = {}) {
    for (const key of Object.keys(mockState.store)) delete mockState.store[key];
    for (const [k, v] of Object.entries(initial)) mockState.store[k] = structuredClone(v);
  }

  afterEach(async () => {
    await clearConversationCache();
    seedStorage();
    vi.useRealTimers();
  });

  it('forgets deleted conversations from memory and storage without resurrecting on flush', async () => {
    vi.useFakeTimers();
    seedStorage({
      'anexo:gemini-conversation-cache': {
        a: { id: 'a', title: 'Chat A', lastSeen: 1000 },
        b: { id: 'b', title: 'Deleted Chat B', lastSeen: 2000 },
      },
    });

    const removed = await forgetConversations(['b']);
    expect(removed).toEqual(['b']);
    expect((await cachedConversationSummaries()).map((item) => item.id)).toEqual(['a']);

    // Simulate a subsequent remember + delayed flush; 'b' must not be resurrected from storage.
    await rememberConversations([summary('c', 'Chat C')]);
    await vi.advanceTimersByTimeAsync(1_000);

    const storedCache = mockState.store['anexo:gemini-conversation-cache'] as Record<
      string,
      unknown
    >;
    expect(Object.keys(storedCache).sort()).toEqual(['a', 'c']);
    expect((await cachedConversationSummaries()).map((item) => item.id).sort()).toEqual(['a', 'c']);
  });

  it('retains only live conversations when complete history is reconciled', async () => {
    seedStorage({
      'anexo:gemini-conversation-cache': {
        a: { id: 'a', title: 'Chat A', lastSeen: 1000, account: 'default' },
        ghost: { id: 'ghost', title: 'Old Deleted Chat', lastSeen: 2000, account: 'default' },
      },
    });

    const pruned = await retainConversations(new Set(['a']));
    expect(pruned).toEqual(['ghost']);
    expect((await cachedConversationSummaries()).map((item) => item.id)).toEqual(['a']);

    // If a previously forgotten id genuinely reappears live, it can be cached again.
    await rememberConversations([summary('ghost', 'Reappeared')]);
    expect((await cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'a',
      'ghost',
    ]);
  });
});

describe('account-scoped conversation cache', () => {
  function seedStorage(initial: Record<string, unknown> = {}) {
    for (const key of Object.keys(mockState.store)) delete mockState.store[key];
    for (const [k, v] of Object.entries(initial)) mockState.store[k] = structuredClone(v);
  }

  function storedCache(): Record<string, Record<string, unknown>> {
    return mockState.store['anexo:gemini-conversation-cache'] as Record<
      string,
      Record<string, unknown>
    >;
  }

  afterEach(async () => {
    await clearConversationCache();
    seedStorage();
    history.replaceState({}, '', '/');
    vi.useRealTimers();
  });

  it('keeps conversations from two accounts side by side', async () => {
    await rememberConversations([summary('a', 'Chat A')], 'u/0');
    await rememberConversations([summary('b', 'Chat B')], 'u/1');

    const all = await cachedConversationSummaries();
    expect(all.map((item) => [item.id, item.account]).sort()).toEqual([
      ['a', 'u/0'],
      ['b', 'u/1'],
    ]);
    expect((await cachedConversationSummaries('u/1')).map((item) => item.id)).toEqual(['b']);
    expect((await cachedConversationSummaries('b/0')).map((item) => item.id)).toEqual([]);
  });

  it('prunes only the current account and preserves other accounts and legacy entries', async () => {
    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Legacy', lastSeen: 4000 },
        stale: { id: 'stale', title: 'Stale A', lastSeen: 3000, account: 'u/0' },
        live: { id: 'live', title: 'Live A', lastSeen: 2000, account: 'u/0' },
        other: { id: 'other', title: 'Other B', lastSeen: 1000, account: 'u/1' },
      },
    });

    const pruned = await retainConversations(new Set(['live']), 'u/0');
    expect(pruned).toEqual(['stale']);
    expect((await cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'legacy',
      'live',
      'other',
    ]);
  });

  it('scopes explicit deletion to the given account', async () => {
    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Legacy', lastSeen: 3000 },
        a: { id: 'a', title: 'Chat A', lastSeen: 2000, account: 'u/0' },
        b: { id: 'b', title: 'Chat B', lastSeen: 1000, account: 'u/1' },
      },
    });

    const removed = await forgetConversations(['a', 'b', 'legacy'], 'u/0');
    expect(removed).toEqual(['a']);
    expect((await cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'b',
      'legacy',
    ]);
  });

  it('does not attribute legacy entries to an account and upgrades them when seen live', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Same title', lastSeen: now },
      },
    });

    expect((await cachedConversationSummaries())[0]?.account).toBeUndefined();
    expect(await cachedConversationAccount('legacy')).toBeUndefined();
    expect(await cachedConversationAccount('missing')).toBeUndefined();

    // Seeing the same conversation live proves which account owns the legacy entry.
    await rememberConversations([summary('legacy', 'Same title')], 'u/0');
    expect(await cachedConversationAccount('legacy')).toBe('u/0');

    await vi.advanceTimersByTimeAsync(1_000);
    expect(storedCache().legacy).toMatchObject({ account: 'u/0' });
  });

  it('preserves legacy entries across reads and flushes', async () => {
    vi.useFakeTimers();
    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Legacy', lastSeen: 1000 },
      },
    });

    await rememberConversations([summary('fresh', 'Fresh A')], 'u/0');
    await vi.advanceTimersByTimeAsync(1_000);

    const stored = storedCache();
    expect(stored.legacy).toEqual({ id: 'legacy', title: 'Legacy', lastSeen: 1000 });
    expect(stored.fresh).toMatchObject({ account: 'u/0' });
  });

  it('caps each account separately instead of evicting one account with another', async () => {
    vi.useFakeTimers();
    const seeded: Record<string, unknown> = {};
    for (let index = 0; index < 501; index += 1) {
      seeded[`a${index}`] = {
        id: `a${index}`,
        title: `Chat A${index}`,
        lastSeen: 1000 + index,
        account: 'u/0',
      };
    }
    seeded.b0 = { id: 'b0', title: 'Chat B0', lastSeen: 1, account: 'u/1' };
    seedStorage({ 'anexo:gemini-conversation-cache': seeded });

    await rememberConversations([summary('a500', 'Chat A500')], 'u/0');
    await vi.advanceTimersByTimeAsync(1_000);

    const stored = storedCache();
    const accountCounts: Record<string, number> = {};
    for (const entry of Object.values(stored)) {
      const account = String(entry.account);
      accountCounts[account] = (accountCounts[account] ?? 0) + 1;
    }
    expect(accountCounts).toEqual({ 'u/0': 500, 'u/1': 1 });
    expect(stored.b0).toMatchObject({ id: 'b0', account: 'u/1' });
  });

  it('persists, validates, and preserves Gem and Share route metadata across jslog-only updates', async () => {
    vi.useFakeTimers();
    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Legacy chat', lastSeen: 1000 },
        invalid: {
          id: 'invalid',
          title: 'Invalid route',
          lastSeen: 1500,
          account: 'u/0',
          routeKind: 'unknown',
          gemId: 'ignored',
        },
        appWithGem: {
          id: 'appWithGem',
          title: 'App with stray gem',
          lastSeen: 1600,
          account: 'u/0',
          routeKind: 'app',
          gemId: 'stray',
        },
      },
    });

    expect(await cachedConversationRoute('legacy')).toEqual({});
    expect(await cachedConversationRoute('missing')).toBeUndefined();
    expect(await cachedConversationRoute('invalid')).toEqual({ account: 'u/0' });
    expect(await cachedConversationRoute('appWithGem')).toEqual({
      account: 'u/0',
      routeKind: 'app',
    });

    await rememberConversations(
      [
        { ...summary('gem1', 'Gem Chat'), routeKind: 'gem', gizmoId: 'gem-alpha' },
        { ...summary('share1', 'Shared Chat'), routeKind: 'share', gizmoId: null },
      ],
      'u/1',
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await cachedConversationRoute('gem1')).toEqual({
      account: 'u/1',
      routeKind: 'gem',
      gemId: 'gem-alpha',
    });
    expect(await cachedConversationRoute('share1')).toEqual({
      account: 'u/1',
      routeKind: 'share',
    });

    // A later jslog-only scrape (without routeKind or gizmoId) must not wipe cached route metadata.
    await rememberConversations([summary('gem1', 'Gem Chat Renamed')], 'u/1');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await cachedConversationRoute('gem1')).toEqual({
      account: 'u/1',
      routeKind: 'gem',
      gemId: 'gem-alpha',
    });
    const summaries = await cachedConversationSummaries('u/1');
    expect(summaries.find((item) => item.id === 'gem1')).toMatchObject({
      title: 'Gem Chat Renamed',
      routeKind: 'gem',
      gizmoId: 'gem-alpha',
    });
    expect(summaries.find((item) => item.id === 'share1')).toMatchObject({
      title: 'Shared Chat',
      routeKind: 'share',
      gizmoId: null,
    });
  });
});
