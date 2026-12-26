import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import type * as ConversationsModule from '../../src/gemini/conversations';
import type { ConversationListOptions, ConversationPage } from '../../src/gemini/conversations';
import type { ConversationSummary } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  listConversationPage: vi.fn(),
  patchConversation: vi.fn(async () => {}),
  deleteConversation: vi.fn(async () => {}),
  dispatchAndCommit: vi.fn(async () => ({})),
}));

vi.mock('@/gemini/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof ConversationsModule>();
  return {
    ...actual,
    listConversationPage: mocks.listConversationPage,
    patchConversation: mocks.patchConversation,
    deleteConversation: mocks.deleteConversation,
  };
});

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

import {
  conversationIndexQueryOptions,
  conversationItems,
  removeConversationsFromQueryCache,
  useConversationIndex,
  useConversationPatch,
} from '../../src/features/conversations/hooks';
import { conversationKeys } from '../../src/features/conversations/query-keys';

function makeSummary(id: string, title = `Chat ${id}`): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    account: 'u/0',
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

describe('conversation hooks cursor repair and anchor fallback', () => {
  beforeEach(() => {
    history.replaceState({}, '', '/u/0/app');
    mocks.listConversationPage.mockReset();
    mocks.patchConversation.mockClear();
    mocks.deleteConversation.mockClear();
    mocks.dispatchAndCommit.mockClear();
  });

  afterEach(() => {
    history.replaceState({}, '', '/');
  });

  it('repairs live page.cursor on deletion so fetchNextPage continues with zero skips', async () => {
    const allLive = ['l1', 'l2', 'l3', 'l4', 'l5'];
    let liveList = [...allLive];

    mocks.listConversationPage.mockImplementation(
      async (options: ConversationListOptions = {}): Promise<ConversationPage> => {
        const start = options.cursor ? liveList.indexOf(options.cursor) + 1 : 0;
        const items = liveList.slice(start, start + 2).map((id) => makeSummary(id));
        const hasMore = start + items.length < liveList.length;
        return {
          items,
          total: liveList.length,
          offset: start,
          limit: 2,
          cursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
          status: hasMore ? 'ok' : 'exhausted',
          liveItemCount: items.length,
        };
      },
    );

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationIndex(true), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(result.current.data?.pages[0]?.cursor).toBe('l2');

    // Delete boundary conversation l2 locally and from the backing live list.
    liveList = liveList.filter((id) => id !== 'l2');
    act(() => {
      removeConversationsFromQueryCache(client, ['l2']);
    });

    await waitFor(() =>
      expect(result.current.data?.pages[0]?.items.map((item) => item.id)).toEqual(['l1']),
    );
    expect(result.current.data?.pages[0]?.cursor).toBe('l1');

    // Next page resumes after l1 and picks up l3, l4 with zero skips.
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(conversationItems(result.current.data).map((item) => item.id)).toEqual([
      'l1',
      'l3',
      'l4',
    ]);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(3));
    expect(conversationItems(result.current.data).map((item) => item.id)).toEqual([
      'l1',
      'l3',
      'l4',
      'l5',
    ]);
  });

  it('repairs page.cursor when archiving via useConversationPatch and preserves cursor on non-removing patches', async () => {
    const client = makeQueryClient();
    const key = conversationKeys.indexFor('u/0');
    client.setQueryData<InfiniteData<ConversationPage>>(key, {
      pages: [
        {
          items: [makeSummary('l1'), makeSummary('l2')],
          total: 4,
          offset: 0,
          limit: 2,
          cursor: 'l2',
          status: 'ok',
          liveItemCount: 2,
        },
      ],
      pageParams: [null],
    });

    // Keep patchConversation pending so we inspect the optimistic patchPages cache state.
    let resolvePatch!: () => void;
    mocks.patchConversation.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePatch = resolve;
        }),
    );

    const { result } = renderHook(() => useConversationPatch(), {
      wrapper: makeWrapper(client),
    });

    // Non-removing patch leaves cursor untouched.
    act(() => {
      result.current.mutate({ id: 'l2', patch: { title: 'Renamed l2' } });
    });
    await waitFor(() => {
      const data = client.getQueryData<InfiniteData<ConversationPage>>(key);
      expect(data?.pages[0]?.items[1]?.title).toBe('Renamed l2');
    });
    expect(client.getQueryData<InfiniteData<ConversationPage>>(key)?.pages[0]?.cursor).toBe('l2');
    resolvePatch();

    // Archiving boundary item repairs cursor to previous surviving live item.
    mocks.patchConversation.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    act(() => {
      result.current.mutate({ id: 'l2', patch: { isArchived: true } });
    });
    await waitFor(() => {
      const data = client.getQueryData<InfiniteData<ConversationPage>>(key);
      expect(data?.pages[0]?.items.map((item) => item.id)).toEqual(['l1']);
    });
    expect(client.getQueryData<InfiniteData<ConversationPage>>(key)?.pages[0]?.cursor).toBe('l1');
    resolvePatch();
  });

  it('rewinds live cursor across earlier pages when an entire trailing live page is deleted, falling back to null when none survive', () => {
    const client = makeQueryClient();
    const key = conversationKeys.indexFor('u/0');
    client.setQueryData<InfiniteData<ConversationPage>>(key, {
      pages: [
        {
          items: [makeSummary('l1'), makeSummary('l2')],
          total: 4,
          offset: 0,
          limit: 2,
          cursor: 'l2',
          status: 'ok',
          liveItemCount: 2,
        },
        {
          items: [makeSummary('l3')],
          total: 4,
          offset: 2,
          limit: 2,
          cursor: 'l3',
          status: 'ok',
          liveItemCount: 1,
        },
      ],
      pageParams: [null, 'l2'],
    });

    // Deleting the sole item on page 2 rewinds page 2's cursor to page 1's last surviving live item.
    removeConversationsFromQueryCache(client, ['l3']);
    let data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[1]?.items).toEqual([]);
    expect(data.pages[1]?.cursor).toBe('l2');

    // Deleting l2 rewinds both page 1 and page 2 cursors to l1.
    removeConversationsFromQueryCache(client, ['l2']);
    data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[0]?.cursor).toBe('l1');
    expect(data.pages[1]?.cursor).toBe('l1');

    // Deleting the last surviving live item l1 falls back to null.
    removeConversationsFromQueryCache(client, ['l1']);
    data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[0]?.cursor).toBeNull();
    expect(data.pages[1]?.cursor).toBeNull();
  });

  it('repairs cache-phase cursors and never points a cache: cursor at a live-only item on mixed transition pages', () => {
    const client = makeQueryClient();
    const key = conversationKeys.indexFor('u/0');
    client.setQueryData<InfiniteData<ConversationPage>>(key, {
      pages: [
        {
          items: [makeSummary('l1'), makeSummary('l2')],
          total: 6,
          offset: 0,
          limit: 2,
          cursor: 'l2',
          status: 'ok',
          liveItemCount: 2,
        },
        {
          // Mixed transition page: 1 live item + 2 cached-only items.
          items: [makeSummary('l3'), makeSummary('c1'), makeSummary('c2')],
          total: 6,
          offset: 2,
          limit: 3,
          cursor: 'cache:c2',
          status: 'ok',
          liveItemCount: 1,
        },
        {
          items: [makeSummary('c3')],
          total: 6,
          offset: 5,
          limit: 3,
          cursor: 'cache:c3',
          status: 'ok',
          liveItemCount: 0,
        },
      ],
      pageParams: [null, 'l2', 'cache:c2'],
    });

    // Deleting c3 (sole item on pure cache page) rewinds to c2 on the mixed page.
    removeConversationsFromQueryCache(client, ['c3']);
    let data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[2]?.cursor).toBe('cache:c2');

    // Deleting c2 rewinds both page 2 and page 3 cursors to cache:c1.
    removeConversationsFromQueryCache(client, ['c2']);
    data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[1]?.cursor).toBe('cache:c1');
    expect(data.pages[2]?.cursor).toBe('cache:c1');

    // Deleting l3 (live item on the mixed page) updates liveItemCount without altering cache:c1.
    removeConversationsFromQueryCache(client, ['l3']);
    data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[1]?.liveItemCount).toBe(0);
    expect(data.pages[1]?.cursor).toBe('cache:c1');

    // Deleting c1 leaves no surviving cache items anywhere -> falls back to 'cache:', never 'cache:l2'.
    removeConversationsFromQueryCache(client, ['c1']);
    data = client.getQueryData<InfiniteData<ConversationPage>>(key)!;
    expect(data.pages[1]?.cursor).toBe('cache:');
    expect(data.pages[2]?.cursor).toBe('cache:');
  });

  it('passes ordered same-phase fallback anchors from conversationIndexQueryOptions and recovers on race-condition deletions', async () => {
    const options = conversationIndexQueryOptions('u/0');
    const page1: ConversationPage = {
      items: [makeSummary('l1'), makeSummary('l2')],
      total: 5,
      offset: 0,
      limit: 2,
      cursor: 'l2',
      status: 'ok',
      liveItemCount: 2,
    };
    const page2: ConversationPage = {
      items: [makeSummary('l3'), makeSummary('c1'), makeSummary('c2')],
      total: 5,
      offset: 2,
      limit: 3,
      cursor: 'cache:c2',
      status: 'ok',
      liveItemCount: 1,
    };

    // Live phase fallback anchors contain only prior live IDs (excluding active cursor l2).
    const nextLiveParam = options.getNextPageParam(page1, [page1]);
    expect(nextLiveParam).toEqual({ cursor: 'l2', fallbackAnchors: ['l1'] });

    // Cache phase fallback anchors exclude live-only items (l1, l2, l3) and active cursor c2.
    const nextCacheParam = options.getNextPageParam(page2, [page1, page2]);
    expect(nextCacheParam).toEqual({ cursor: 'cache:c2', fallbackAnchors: ['c1'] });

    // Simulate race condition: l2 vanished in Gemini before local removal reconciled it,
    // and queryFn forwards fallbackAnchors to listConversationPage.
    mocks.listConversationPage.mockResolvedValueOnce({
      items: [makeSummary('l1'), makeSummary('l3'), makeSummary('l4')],
      total: 3,
      offset: 0,
      limit: 40,
      cursor: null,
      status: 'exhausted',
      liveItemCount: 3,
    });

    const recoveredPage = await options.queryFn({ pageParam: nextLiveParam! });
    expect(mocks.listConversationPage).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: 'l2',
        fallbackAnchors: ['l1'],
        account: 'u/0',
      }),
    );

    // conversationItems deduplicates overlapping rows (l1) cleanly across pages.
    const merged = conversationItems({
      pages: [page1, recoveredPage],
      pageParams: [null, nextLiveParam],
    });
    expect(merged.map((item) => item.id)).toEqual(['l1', 'l2', 'l3', 'l4']);
  });

  it('repairs cache-phase cursor on deletion and continues fetching remaining cached items with zero skips', async () => {
    let cachedList = ['c1', 'c2', 'c3', 'c4'];

    mocks.listConversationPage.mockImplementation(
      async (options: ConversationListOptions = {}): Promise<ConversationPage> => {
        const afterId = options.cursor?.startsWith('cache:')
          ? options.cursor.slice('cache:'.length) || null
          : null;
        const start = afterId ? cachedList.indexOf(afterId) + 1 : 0;
        const items = cachedList.slice(start, start + 2).map((id) => makeSummary(id));
        const hasMore = start + items.length < cachedList.length;
        return {
          items,
          total: cachedList.length,
          offset: start,
          limit: 2,
          cursor: hasMore && items.length > 0 ? `cache:${items[items.length - 1]!.id}` : null,
          status: hasMore ? 'ok' : 'exhausted',
          liveItemCount: 0,
        };
      },
    );

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationIndex(true), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(result.current.data?.pages[0]?.cursor).toBe('cache:c2');

    cachedList = cachedList.filter((id) => id !== 'c2');
    act(() => {
      removeConversationsFromQueryCache(client, ['c2']);
    });

    await waitFor(() =>
      expect(result.current.data?.pages[0]?.items.map((item) => item.id)).toEqual(['c1']),
    );
    expect(result.current.data?.pages[0]?.cursor).toBe('cache:c1');

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(conversationItems(result.current.data).map((item) => item.id)).toEqual([
      'c1',
      'c3',
      'c4',
    ]);
  });
});
