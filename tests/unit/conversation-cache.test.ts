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
        a: { id: 'a', title: 'Chat A', lastSeen: 1000 },
        ghost: { id: 'ghost', title: 'Old Deleted Chat', lastSeen: 2000 },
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
