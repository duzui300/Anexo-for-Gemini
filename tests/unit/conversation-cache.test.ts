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
  touchConversationActivity,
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

  it('unifies persisted and caller-supplied default account keys under u/0 without wiping storage', async () => {
    vi.useFakeTimers();
    seedStorage({
      'anexo:gemini-conversation-cache': {
        fromDefault: {
          id: 'fromDefault',
          title: 'From Default',
          lastSeen: 3000,
          account: 'default',
        },
        staleDefault: {
          id: 'staleDefault',
          title: 'Stale Default',
          lastSeen: 2500,
          account: 'default',
        },
        fromU0: { id: 'fromU0', title: 'From U0', lastSeen: 2000, account: 'u/0' },
        staleU0: { id: 'staleU0', title: 'Stale U0', lastSeen: 1500, account: 'u/0' },
        other: { id: 'other', title: 'Other Account', lastSeen: 1000, account: 'u/1' },
      },
    });

    // Reading under u/0 or legacy 'default' returns both sets transparently normalized to u/0.
    const u0Summaries = await cachedConversationSummaries('u/0');
    expect(u0Summaries.map((item) => [item.id, item.account])).toEqual([
      ['fromDefault', 'u/0'],
      ['staleDefault', 'u/0'],
      ['fromU0', 'u/0'],
      ['staleU0', 'u/0'],
    ]);
    expect((await cachedConversationSummaries('default')).map((item) => item.id)).toEqual([
      'fromDefault',
      'staleDefault',
      'fromU0',
      'staleU0',
    ]);
    expect(await cachedConversationAccount('fromDefault')).toBe('u/0');

    // Caller-supplied 'default' writes are stored as 'u/0'.
    await rememberConversations([summary('addedViaDefault', 'Added Via Default')], 'default');
    expect(await cachedConversationAccount('addedViaDefault')).toBe('u/0');

    // retainConversations prunes stale entries from both legacy 'default' and 'u/0' while keeping u/1.
    const pruned = await retainConversations(new Set(['fromDefault', 'fromU0']), 'u/0');
    expect([...pruned].sort()).toEqual(['addedViaDefault', 'staleDefault', 'staleU0']);
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toEqual([
      'fromDefault',
      'fromU0',
    ]);
    expect((await cachedConversationSummaries('u/1')).map((item) => item.id)).toEqual(['other']);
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

  it('keeps lastActiveAt decoupled from passive rememberConversations scrapes after 60 seconds', async () => {
    vi.useFakeTimers();
    const base = new Date(2026, 9, 24, 12, 0, 0).getTime();
    vi.setSystemTime(base);

    seedStorage({
      'anexo:gemini-conversation-cache': {
        legacy: { id: 'legacy', title: 'Legacy chat', lastSeen: base - 10_000, account: 'u/0' },
        older: {
          id: 'older',
          title: 'Older active chat',
          lastSeen: base - 10_000,
          lastActiveAt: base - 86_400_000 * 5,
          account: 'u/0',
        },
      },
    });

    // Legacy entry without lastActiveAt returns updateTime: null.
    const initial = await cachedConversationSummaries('u/0');
    expect(initial.find((item) => item.id === 'legacy')?.updateTime).toBeNull();
    expect(initial.find((item) => item.id === 'older')?.updateTime).toBe(base - 86_400_000 * 5);

    // Advance past TOUCH_INTERVAL_MS (60s) and run a passive sidebar scrape.
    vi.advanceTimersByTime(65_000);
    await rememberConversations(
      [
        summary('legacy', 'Legacy chat'),
        summary('older', 'Older active chat'),
        summary('brand-new', 'Passively scraped'),
      ],
      'u/0',
    );
    await vi.advanceTimersByTimeAsync(1_000);

    const stored = storedCache();
    expect(stored.legacy?.lastSeen).toBe(base + 65_000);
    expect(stored.legacy?.lastActiveAt).toBeUndefined();
    expect(stored.older?.lastSeen).toBe(base + 65_000);
    expect(stored.older?.lastActiveAt).toBe(base - 86_400_000 * 5);
    expect(stored['brand-new']?.lastSeen).toBe(base + 65_000);
    expect(stored['brand-new']?.lastActiveAt).toBeUndefined();

    const afterScrape = await cachedConversationSummaries('u/0');
    expect(afterScrape.find((item) => item.id === 'legacy')?.updateTime).toBeNull();
    expect(afterScrape.find((item) => item.id === 'older')?.updateTime).toBe(base - 86_400_000 * 5);
    expect(afterScrape.find((item) => item.id === 'brand-new')?.updateTime).toBeNull();
  });

  it('updates lastActiveAt only for the touched conversation and throttles repeated streaming writes', async () => {
    vi.useFakeTimers();
    const base = new Date(2026, 9, 24, 12, 0, 0).getTime();
    vi.setSystemTime(base);

    await rememberConversations(
      [summary('active', 'Active chat'), summary('idle', 'Idle chat')],
      'u/0',
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const setCallsBeforeTouch = mockState.local.set.mock.calls.length;

    // Touch only 'active' at t = base + 1_000.
    await touchConversationActivity('active', { account: 'u/0' });
    const firstTouchAt = Date.now();

    // Rapid streaming updates within FLUSH_DELAY_MS (800ms) are throttled and coalesce into one flush.
    vi.advanceTimersByTime(200);
    await touchConversationActivity('active', { account: 'u/0' });
    vi.advanceTimersByTime(200);
    await touchConversationActivity('active', { account: 'u/0' });

    await vi.advanceTimersByTimeAsync(500);
    expect(mockState.local.set.mock.calls.length).toBe(setCallsBeforeTouch + 1);

    const summariesAfterFirst = await cachedConversationSummaries('u/0');
    expect(summariesAfterFirst.find((item) => item.id === 'active')?.updateTime).toBe(firstTouchAt);
    expect(summariesAfterFirst.find((item) => item.id === 'idle')?.updateTime).toBeNull();

    // Once >= FLUSH_DELAY_MS has elapsed, a subsequent transcript update advances lastActiveAt.
    vi.advanceTimersByTime(1_000);
    await touchConversationActivity('active', { account: 'u/0' });
    const secondTouchAt = Date.now();
    await vi.advanceTimersByTimeAsync(900);

    const summariesAfterSecond = await cachedConversationSummaries('u/0');
    expect(summariesAfterSecond.find((item) => item.id === 'active')?.updateTime).toBe(
      secondTouchAt,
    );
    expect(summariesAfterSecond.find((item) => item.id === 'idle')?.updateTime).toBeNull();
  });
});

describe('multi-tab conversation cache sync', () => {
  type StorageChangeListener = (
    changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
    areaName: string,
  ) => void;

  function createSharedStorage(initial: Record<string, unknown> = {}) {
    const store: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(initial)) store[k] = structuredClone(v);
    const listeners = new Set<StorageChangeListener>();

    const dispatch = (
      changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
      areaName = 'local',
    ) => {
      if (Object.keys(changes).length === 0) return;
      for (const listener of [...listeners]) {
        listener(structuredClone(changes), areaName);
      }
    };

    const local = {
      get: vi.fn(async (key?: string | string[] | null) => {
        if (typeof key === 'string') {
          return key in store ? { [key]: structuredClone(store[key]) } : {};
        }
        return structuredClone(store);
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
        for (const [k, v] of Object.entries(items)) {
          const oldValue = k in store ? structuredClone(store[k]) : undefined;
          store[k] = structuredClone(v);
          changes[k] = { oldValue, newValue: structuredClone(v) };
        }
        dispatch(changes, 'local');
      }),
      remove: vi.fn(async (key: string | string[]) => {
        const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
        for (const k of Array.isArray(key) ? key : [key]) {
          if (k in store) {
            const oldValue = structuredClone(store[k]);
            delete store[k];
            changes[k] = { oldValue, newValue: undefined };
          }
        }
        dispatch(changes, 'local');
      }),
    };

    const onChanged = {
      addListener: vi.fn((listener: StorageChangeListener) => {
        listeners.add(listener);
      }),
      removeListener: vi.fn((listener: StorageChangeListener) => {
        listeners.delete(listener);
      }),
    };

    return { store, local, onChanged, listeners, dispatch };
  }

  async function loadTab(storage: ReturnType<typeof createSharedStorage>) {
    vi.resetModules();
    vi.doMock('wxt/browser', () => ({
      browser: {
        storage: {
          local: storage.local,
          onChanged: storage.onChanged,
        },
      },
    }));
    return import('../../src/gemini/conversation-cache');
  }

  afterEach(() => {
    vi.doUnmock('wxt/browser');
    vi.resetModules();
    vi.useRealTimers();
  });

  it('removes a deleted chat from another open tab and prevents resurrection on later flushes', async () => {
    vi.useFakeTimers();
    const storage = createSharedStorage({
      'anexo:gemini-conversation-cache': {
        a: { id: 'a', title: 'Chat A', lastSeen: 1000, account: 'u/0' },
        b: { id: 'b', title: 'Deleted Chat B', lastSeen: 2000, account: 'u/0' },
      },
    });

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);

    // Warm both tabs' in-memory caches.
    expect((await tabA.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'a',
      'b',
    ]);
    expect((await tabB.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'a',
      'b',
    ]);

    // Tab A deletes 'b'; Tab B immediately drops 'b' via storage.onChanged.
    const removed = await tabA.forgetConversations(['b'], 'u/0');
    expect(removed).toEqual(['b']);
    expect((await tabB.cachedConversationSummaries()).map((item) => item.id)).toEqual(['a']);

    // Tab B later remembers and flushes a new chat 'c'; 'b' must NOT be resurrected.
    await tabB.rememberConversations([summary('c', 'Chat C')], 'u/0');
    await vi.advanceTimersByTimeAsync(1_000);

    const persisted = storage.store['anexo:gemini-conversation-cache'] as Record<string, unknown>;
    expect(Object.keys(persisted).sort()).toEqual(['a', 'c']);
    expect((await tabA.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'a',
      'c',
    ]);
    expect((await tabB.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'a',
      'c',
    ]);
  });

  it('clears another open tab memory and aborts its pending flush timer on clearConversationCache', async () => {
    vi.useFakeTimers();
    const storage = createSharedStorage({
      'anexo:gemini-conversation-cache': {
        old: { id: 'old', title: 'Pre-reset Chat', lastSeen: 1000, account: 'u/0' },
      },
    });

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);

    // Tab B loads cache and queues a pending write (flush timer scheduled).
    await tabB.rememberConversations([summary('pending', 'Pending Chat')], 'u/0');
    expect((await tabB.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'old',
      'pending',
    ]);

    // Tab A resets Anexo data (removes the cache key).
    await tabA.clearConversationCache();
    expect('anexo:gemini-conversation-cache' in storage.store).toBe(false);

    // Tab B's memory is cleared and its scheduled flush timer is cancelled.
    expect(await tabB.cachedConversationSummaries()).toEqual([]);

    // Advancing past the flush delay must NOT re-insert pre-reset rows.
    await vi.advanceTimersByTimeAsync(2_000);
    expect('anexo:gemini-conversation-cache' in storage.store).toBe(false);
    expect(await tabB.cachedConversationSummaries()).toEqual([]);
  });

  it('syncs newly remembered conversations, account, and route metadata to another open tab without reload', async () => {
    vi.useFakeTimers();
    const storage = createSharedStorage();

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);

    // Warm Tab A's cache (initially empty).
    expect(await tabA.cachedConversationSummaries()).toEqual([]);

    // Tab B caches a Gem chat under Account B and flushes it.
    await tabB.rememberConversations(
      [{ ...summary('gem-b', 'Account B Gem'), routeKind: 'gem', gizmoId: 'gem-42' }],
      'u/1',
    );
    await vi.advanceTimersByTimeAsync(1_000);

    // Tab A immediately resolves summaries, account, and route metadata without reloading.
    const summariesInA = await tabA.cachedConversationSummaries();
    expect(summariesInA).toHaveLength(1);
    expect(summariesInA[0]).toMatchObject({
      id: 'gem-b',
      title: 'Account B Gem',
      account: 'u/1',
      routeKind: 'gem',
      gizmoId: 'gem-42',
    });
    expect(await tabA.cachedConversationAccount('gem-b')).toBe('u/1');
    expect(await tabA.cachedConversationRoute('gem-b')).toEqual({
      account: 'u/1',
      routeKind: 'gem',
      gemId: 'gem-42',
    });
  });

  it('preserves unflushed local edits when external storage updates arrive without self-echo loops', async () => {
    vi.useFakeTimers();
    const storage = createSharedStorage({
      'anexo:gemini-conversation-cache': {
        shared: { id: 'shared', title: 'Shared Chat', lastSeen: 1000, account: 'u/0' },
      },
    });

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);

    await tabA.cachedConversationSummaries();
    await tabB.cachedConversationSummaries();

    // Tab B queues a local upsert that has not flushed yet.
    await tabB.rememberConversations([summary('local-b', 'Local B')], 'u/1');

    // Tab A writes and flushes a different chat before Tab B flushes.
    await tabA.rememberConversations([summary('from-a', 'From A')], 'u/0');
    await vi.advanceTimersByTimeAsync(800);

    // Both tabs converge with all three entries and no extra writes after convergence.
    const setCallsAfterFlush = storage.local.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(storage.local.set.mock.calls.length).toBe(setCallsAfterFlush);

    expect((await tabA.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'from-a',
      'local-b',
      'shared',
    ]);
    expect((await tabB.cachedConversationSummaries()).map((item) => item.id).sort()).toEqual([
      'from-a',
      'local-b',
      'shared',
    ]);
  });

  it('clears a conflicting pending upsert when forgetConversations deletes the same id', async () => {
    vi.useFakeTimers();
    const storage = createSharedStorage();

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);
    await tabB.cachedConversationSummaries();

    // Tab A remembers 'ephemeral' (pending upsert, not yet flushed) then immediately forgets it.
    await tabA.rememberConversations([summary('ephemeral', 'Ephemeral Chat')], 'u/0');
    const removed = await tabA.forgetConversations(['ephemeral'], 'u/0');
    expect(removed).toEqual(['ephemeral']);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(await tabA.cachedConversationSummaries()).toEqual([]);
    expect(await tabB.cachedConversationSummaries()).toEqual([]);
    const persisted = storage.store['anexo:gemini-conversation-cache'] as Record<string, unknown>;
    expect(persisted).toEqual({});
  });

  it('ignores non-local storage events and unrelated local keys', async () => {
    const storage = createSharedStorage({
      'anexo:gemini-conversation-cache': {
        a: { id: 'a', title: 'Chat A', lastSeen: 1000, account: 'u/0' },
      },
    });

    const tabA = await loadTab(storage);
    expect((await tabA.cachedConversationSummaries()).map((item) => item.id)).toEqual(['a']);

    storage.dispatch({ 'anexo:gemini-conversation-cache': { newValue: undefined } }, 'sync');
    storage.dispatch({ 'anexo:db': { newValue: {} } }, 'local');

    expect((await tabA.cachedConversationSummaries()).map((item) => item.id)).toEqual(['a']);
  });

  it('preserves lastActiveAt across tabs when another tab flushes a newer passive lastSeen', async () => {
    vi.useFakeTimers();
    const base = 100_000;
    vi.setSystemTime(base);
    const storage = createSharedStorage({
      'anexo:gemini-conversation-cache': {
        a: { id: 'a', title: 'Chat A', lastSeen: base - 70_000, account: 'u/0' },
      },
    });

    const tabA = await loadTab(storage);
    const tabB = await loadTab(storage);

    await tabA.cachedConversationSummaries('u/0');
    await tabB.cachedConversationSummaries('u/0');

    // Tab A records confirmed user activity at t = base.
    await tabA.touchConversationActivity('a', { account: 'u/0' });
    await vi.advanceTimersByTimeAsync(900);

    // Tab B passively scrapes the sidebar at a later time; its flush must not erase Tab A's lastActiveAt.
    vi.advanceTimersByTime(65_000);
    await tabB.rememberConversations([summary('a', 'Chat A Renamed')], 'u/0');
    await vi.advanceTimersByTimeAsync(900);

    const inA = await tabA.cachedConversationSummaries('u/0');
    const inB = await tabB.cachedConversationSummaries('u/0');
    expect(inA[0]?.title).toBe('Chat A Renamed');
    expect(inA[0]?.updateTime).toBe(base);
    expect(inB[0]?.updateTime).toBe(base);
  });
});
