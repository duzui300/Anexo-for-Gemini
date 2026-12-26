import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import type * as ConversationsModule from '../../src/gemini/conversations';
import type { ConversationPage } from '../../src/gemini/conversations';
import type { ConversationDetail, ConversationSummary } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  listConversationPage: vi.fn(),
  searchConversationPage: vi.fn(),
  getConversation: vi.fn(),
  deleteConversation: vi.fn(async () => {}),
  patchConversation: vi.fn(async () => {}),
  dispatchAndCommit: vi.fn(async () => ({})),
}));

vi.mock('@/gemini/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof ConversationsModule>();
  return {
    ...actual,
    listConversationPage: mocks.listConversationPage,
    searchConversationPage: mocks.searchConversationPage,
    getConversation: mocks.getConversation,
    deleteConversation: mocks.deleteConversation,
    patchConversation: mocks.patchConversation,
  };
});

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

import {
  conversationIndexQueryOptions,
  conversationItems,
  isPaginationPausedStatus,
  lastConversationPageStatus,
  removeConversationsFromQueryCache,
  useConversationDelete,
  useConversationDetail,
  useConversationIndex,
  useConversationIndexPageStatus,
  useConversationPatch,
  useConversationSearch,
} from '../../src/features/conversations/hooks';
import { conversationKeys } from '../../src/features/conversations/query-keys';

function makeSummary(
  id: string,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    title: `Chat ${id}`,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    account: 'u/0',
    ...overrides,
  };
}

function makeDetail(id: string, overrides: Partial<ConversationDetail> = {}): ConversationDetail {
  return {
    id,
    title: `Detail ${id}`,
    messages: [{ id: 'm1', role: 'user', text: 'Hello', createTime: null }],
    createTime: null,
    updateTime: null,
    ...overrides,
  };
}

function makePage(overrides: Partial<ConversationPage> = {}): ConversationPage {
  return {
    items: [],
    total: 0,
    offset: 0,
    limit: 40,
    cursor: null,
    status: 'ok',
    ...overrides,
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
      },
      mutations: {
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

beforeEach(() => {
  history.replaceState({}, '', '/u/0/app');
  mocks.listConversationPage.mockReset();
  mocks.searchConversationPage.mockReset();
  mocks.getConversation.mockReset();
  mocks.deleteConversation.mockReset().mockResolvedValue(undefined);
  mocks.patchConversation.mockReset().mockResolvedValue(undefined);
  mocks.dispatchAndCommit.mockReset().mockResolvedValue({});
});

afterEach(() => {
  history.replaceState({}, '', '/');
  vi.clearAllMocks();
});

describe('lastConversationPageStatus and isPaginationPausedStatus', () => {
  it('returns null when data is undefined, empty, or last page omits status', () => {
    expect(lastConversationPageStatus(undefined)).toBeNull();
    expect(lastConversationPageStatus({ pages: [], pageParams: [] })).toBeNull();
    expect(
      lastConversationPageStatus({
        pages: [{ items: [], total: 0, offset: 0, limit: 40, cursor: null }],
        pageParams: [null],
      }),
    ).toBeNull();
  });

  it('returns the status from the last page', () => {
    expect(
      lastConversationPageStatus({
        pages: [makePage({ status: 'ok' }), makePage({ status: 'timeout' })],
        pageParams: [null, 'c1'],
      }),
    ).toBe('timeout');
  });

  it('identifies timeout and offline as paused statuses', () => {
    expect(isPaginationPausedStatus('timeout')).toBe(true);
    expect(isPaginationPausedStatus('offline')).toBe(true);
    expect(isPaginationPausedStatus('ok')).toBe(false);
    expect(isPaginationPausedStatus('exhausted')).toBe(false);
    expect(isPaginationPausedStatus(null)).toBe(false);
    expect(isPaginationPausedStatus(undefined)).toBe(false);
  });
});

describe('conversationIndexQueryOptions', () => {
  it('forwards null, string, and object pageParams along with account and signal', async () => {
    const options = conversationIndexQueryOptions('u/2');
    expect(options.queryKey).toEqual(conversationKeys.indexFor('u/2'));
    expect(options.initialPageParam).toBeNull();

    const controller = new AbortController();
    mocks.listConversationPage.mockResolvedValue(makePage());

    await options.queryFn({ pageParam: null, signal: controller.signal });
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith({
      cursor: null,
      fallbackAnchors: undefined,
      limit: 40,
      account: 'u/2',
      signal: controller.signal,
    });

    await options.queryFn({ pageParam: 'conv-1', signal: controller.signal });
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith({
      cursor: 'conv-1',
      fallbackAnchors: undefined,
      limit: 40,
      account: 'u/2',
      signal: controller.signal,
    });

    await options.queryFn({
      pageParam: { cursor: 'conv-2', fallbackAnchors: ['conv-1'] },
      signal: controller.signal,
    });
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith({
      cursor: 'conv-2',
      fallbackAnchors: ['conv-1'],
      limit: 40,
      account: 'u/2',
      signal: controller.signal,
    });
  });

  it('returns undefined when lastPage.cursor is null and plain cursor when no fallback anchors exist', () => {
    const options = conversationIndexQueryOptions('u/0');
    const exhaustedPage = makePage({ items: [makeSummary('a')], cursor: null });
    expect(options.getNextPageParam(exhaustedPage, [exhaustedPage])).toBeUndefined();

    const singleItemPage = makePage({
      items: [makeSummary('a')],
      cursor: 'a',
      liveItemCount: 1,
    });
    expect(options.getNextPageParam(singleItemPage, [singleItemPage])).toBe('a');
  });

  it('caps fallbackAnchors to the most recent 80 same-phase items and infers phase when liveItemCount is omitted', () => {
    const options = conversationIndexQueryOptions('u/0');
    const items = Array.from({ length: 85 }, (_, index) => makeSummary(`l-${index}`));
    const page1 = makePage({
      items: [...items.slice(0, 50), makeSummary('l-0')],
      cursor: 'l-49',
    });
    const page2 = makePage({
      items: items.slice(50),
      cursor: 'l-84',
    });

    const nextLive = options.getNextPageParam(page2, [page1, page2]);
    expect(nextLive).toEqual({
      cursor: 'l-84',
      fallbackAnchors: Array.from({ length: 80 }, (_, index) => `l-${index + 4}`),
    });

    const cachePage = makePage({
      items: [makeSummary('c1'), makeSummary('c2')],
      cursor: 'cache:',
    });
    const nextCache = options.getNextPageParam(cachePage, [page1, cachePage]);
    expect(nextCache).toEqual({
      cursor: 'cache:',
      fallbackAnchors: ['c1', 'c2'],
    });
  });
});

describe('useConversationIndex', () => {
  it('stays idle when disabled', () => {
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationIndex(false), {
      wrapper: makeWrapper(client),
    });

    expect(mocks.listConversationPage).not.toHaveBeenCalled();
    expect(result.current.pageStatus).toBeNull();
    expect(result.current.paginationPaused).toBe(false);
  });

  it('fetches pages for the active account and exposes pageStatus and paginationPaused', async () => {
    history.replaceState({}, '', '/u/3/app');
    mocks.listConversationPage
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('a', { account: 'u/3' }), makeSummary('b', { account: 'u/3' })],
          total: 3,
          cursor: 'b',
          status: 'ok',
        }),
      )
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('c', { account: 'u/3' })],
          total: 3,
          offset: 2,
          cursor: 'c',
          status: 'offline',
        }),
      );

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationIndex(true), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.listConversationPage).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'u/3', cursor: null, limit: 40 }),
    );
    expect(result.current.pageStatus).toBe('ok');
    expect(result.current.paginationPaused).toBe(false);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(result.current.pageStatus).toBe('offline');
    expect(result.current.paginationPaused).toBe(true);
  });
});

describe('useConversationIndexPageStatus', () => {
  it('returns null when rendered outside a QueryClientProvider', () => {
    const { result } = renderHook(() => useConversationIndexPageStatus());
    expect(result.current).toBeNull();
  });

  it('subscribes to query cache updates for the current account', async () => {
    history.replaceState({}, '', '/u/1/app');
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationIndexPageStatus(), {
      wrapper: makeWrapper(client),
    });

    expect(result.current).toBeNull();

    // Updating another account does not affect u/1.
    act(() => {
      client.setQueryData<InfiniteData<ConversationPage>>(conversationKeys.indexFor('u/2'), {
        pages: [makePage({ status: 'timeout' })],
        pageParams: [null],
      });
    });
    expect(result.current).toBeNull();

    // Updating u/1 updates the hook snapshot reactively.
    act(() => {
      client.setQueryData<InfiniteData<ConversationPage>>(conversationKeys.indexFor('u/1'), {
        pages: [makePage({ status: 'ok' })],
        pageParams: [null],
      });
    });
    await waitFor(() => expect(result.current).toBe('ok'));

    act(() => {
      client.setQueryData<InfiniteData<ConversationPage>>(conversationKeys.indexFor('u/1'), {
        pages: [makePage({ status: 'ok' }), makePage({ status: 'timeout' })],
        pageParams: [null, 'c1'],
      });
    });
    await waitFor(() => expect(result.current).toBe('timeout'));
  });
});

describe('useConversationDetail', () => {
  it('does not fetch when id is null', () => {
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationDetail(null), {
      wrapper: makeWrapper(client),
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(mocks.getConversation).not.toHaveBeenCalled();
  });

  it('does not fetch when enabled is false', () => {
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationDetail('conv-1', false), {
      wrapper: makeWrapper(client),
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(mocks.getConversation).not.toHaveBeenCalled();
  });

  it('fetches and caches conversation detail when id is provided and enabled', async () => {
    const detail = makeDetail('conv-1', { title: 'My chat' });
    mocks.getConversation.mockResolvedValueOnce(detail);

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationDetail('conv-1'), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.getConversation).toHaveBeenCalledWith('conv-1');
    expect(result.current.data).toEqual(detail);
    expect(client.getQueryData(conversationKeys.detail('conv-1'))).toEqual(detail);
  });
});

describe('useConversationSearch', () => {
  it('does not fetch for empty or whitespace-only queries', () => {
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationSearch('   \t\n  '), {
      wrapper: makeWrapper(client),
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(mocks.searchConversationPage).not.toHaveBeenCalled();
  });

  it('trims the query, scopes by account key, and paginates via cursor', async () => {
    history.replaceState({}, '', '/u/2/app');
    mocks.searchConversationPage
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('s1'), makeSummary('s2')],
          total: 3,
          cursor: 'cursor-1',
        }),
      )
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('s3')],
          total: 3,
          offset: 2,
          cursor: null,
        }),
      );

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationSearch('  vitest hooks  '), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.searchConversationPage).toHaveBeenCalledWith(
      'vitest hooks',
      null,
      expect.objectContaining({ account: 'u/2', signal: expect.any(AbortSignal) }),
    );
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(mocks.searchConversationPage).toHaveBeenNthCalledWith(
      2,
      'vitest hooks',
      'cursor-1',
      expect.objectContaining({ account: 'u/2', signal: expect.any(AbortSignal) }),
    );
    expect(result.current.hasNextPage).toBe(false);
    expect(conversationItems(result.current.data).map((item) => item.id)).toEqual([
      's1',
      's2',
      's3',
    ]);
  });
});

describe('conversationItems', () => {
  it('returns an empty array when data is undefined', () => {
    expect(conversationItems(undefined)).toEqual([]);
  });

  it('flattens pages in order and deduplicates repeated conversation ids', () => {
    const firstA = makeSummary('a', { title: 'First A' });
    const duplicateA = makeSummary('a', { title: 'Duplicate A' });
    const itemB = makeSummary('b');
    const itemC = makeSummary('c');

    const data: InfiniteData<ConversationPage> = {
      pages: [
        makePage({ items: [firstA, itemB] }),
        makePage({ items: [duplicateA, itemC, itemB] }),
      ],
      pageParams: [null, 'b'],
    };

    expect(conversationItems(data)).toEqual([firstA, itemB, itemC]);
  });
});

describe('removeConversationsFromQueryCache', () => {
  it('evicts conversations from index, search, and detail caches while handling null, zero, and undefined data', () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const emptyIndexKey = conversationKeys.indexFor('u/1');
    const searchKey = conversationKeys.searchFor('u/0', 'alpha');
    const detailKeyA = conversationKeys.detail('a');
    const detailKeyB = conversationKeys.detail('b');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [
        makePage({ items: [makeSummary('a'), makeSummary('b')], total: 2, cursor: 'b' }),
        makePage({ items: [makeSummary('c')], total: null, cursor: null }),
        makePage({ items: [makeSummary('d')], total: 0, cursor: null }),
      ],
      pageParams: [null, 'b', null],
    });
    // Explicitly seed a cache entry with undefined data to verify removeFromPages handles it.
    client.getQueryCache().build(client, { queryKey: emptyIndexKey });

    client.setQueryData<InfiniteData<ConversationPage>>(searchKey, {
      pages: [
        makePage({ items: [makeSummary('a'), makeSummary('d')], total: 0, cursor: null }),
        makePage({ items: [makeSummary('b')], total: null, cursor: null }),
      ],
      pageParams: [null, null],
    });

    client.setQueryData(detailKeyA, makeDetail('a'));
    client.setQueryData(detailKeyB, makeDetail('b'));

    removeConversationsFromQueryCache(client, ['a', 'd']);

    const nextIndex = client.getQueryData<InfiniteData<ConversationPage>>(indexKey)!;
    expect(nextIndex.pages[0]?.items.map((item) => item.id)).toEqual(['b']);
    expect(nextIndex.pages[0]?.total).toBe(1);
    expect(nextIndex.pages[1]?.items.map((item) => item.id)).toEqual(['c']);
    expect(nextIndex.pages[1]?.total).toBeNull();
    expect(nextIndex.pages[2]?.items).toEqual([]);
    expect(nextIndex.pages[2]?.total).toBe(0);

    expect(client.getQueryData(emptyIndexKey)).toBeUndefined();

    const nextSearch = client.getQueryData<InfiniteData<ConversationPage>>(searchKey)!;
    expect(nextSearch.pages[0]?.items).toEqual([]);
    expect(nextSearch.pages[0]?.total).toBe(0);
    expect(nextSearch.pages[1]?.items.map((item) => item.id)).toEqual(['b']);
    expect(nextSearch.pages[1]?.total).toBeNull();

    expect(client.getQueryState(detailKeyA)).toBeUndefined();
    expect(client.getQueryData(detailKeyB)).toEqual(makeDetail('b'));
  });
});

describe('useConversationDelete', () => {
  it('deletes the conversation, commits local state, and evicts index, search, and detail caches', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const searchKey = conversationKeys.searchFor('u/0', 'hello');
    const detailKey = conversationKeys.detail('c1');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [makePage({ items: [makeSummary('c1'), makeSummary('c2')], total: 2 })],
      pageParams: [null],
    });
    client.setQueryData<InfiniteData<ConversationPage>>(searchKey, {
      pages: [makePage({ items: [makeSummary('c1')], total: 1 })],
      pageParams: [null],
    });
    client.setQueryData(detailKey, makeDetail('c1'));

    const { result } = renderHook(() => useConversationDelete(), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      const deletedId = await result.current.mutateAsync('c1');
      expect(deletedId).toBe('c1');
    });

    expect(mocks.deleteConversation).toHaveBeenCalledWith('c1');
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/delete',
      conversationId: 'c1',
    });

    expect(
      client
        .getQueryData<InfiniteData<ConversationPage>>(indexKey)
        ?.pages[0]?.items.map((i) => i.id),
    ).toEqual(['c2']);
    expect(client.getQueryData<InfiniteData<ConversationPage>>(searchKey)?.pages[0]?.items).toEqual(
      [],
    );
    expect(client.getQueryState(detailKey)).toBeUndefined();
  });

  it('does not commit or evict caches when deleteConversation rejects', async () => {
    mocks.deleteConversation.mockRejectedValueOnce(new Error('network down'));

    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [makePage({ items: [makeSummary('c1')], total: 1 })],
      pageParams: [null],
    });

    const { result } = renderHook(() => useConversationDelete(), {
      wrapper: makeWrapper(client),
    });

    await expect(
      act(async () => {
        await result.current.mutateAsync('c1');
      }),
    ).rejects.toThrow('network down');

    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();
    expect(
      client
        .getQueryData<InfiniteData<ConversationPage>>(indexKey)
        ?.pages[0]?.items.map((i) => i.id),
    ).toEqual(['c1']);
  });
});

describe('useConversationPatch', () => {
  it('optimistically updates title, isStarred, gizmoId, and cached detail, then invalidates on settle', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const emptyIndexKey = conversationKeys.indexFor('u/1');
    const searchKey = conversationKeys.searchFor('u/0', 'chat');
    const detailKey = conversationKeys.detail('c1');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [makePage({ items: [makeSummary('c1'), makeSummary('c2')], total: 2 })],
      pageParams: [null],
    });
    client.getQueryCache().build(client, { queryKey: emptyIndexKey });
    client.setQueryData<InfiniteData<ConversationPage>>(searchKey, {
      pages: [makePage({ items: [makeSummary('c1')], total: 1 })],
      pageParams: [null],
    });
    client.setQueryData(detailKey, makeDetail('c1', { title: 'Original Detail' }));

    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');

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

    act(() => {
      result.current.mutate({
        id: 'c1',
        patch: { title: 'Updated Title', isStarred: true, gizmoId: 'gem-1' },
      });
    });

    await waitFor(() => {
      const indexData = client.getQueryData<InfiniteData<ConversationPage>>(indexKey);
      expect(indexData?.pages[0]?.items[0]?.title).toBe('Updated Title');
    });

    const optimisticIndex = client.getQueryData<InfiniteData<ConversationPage>>(indexKey)!;
    expect(optimisticIndex.pages[0]?.items[0]).toMatchObject({
      id: 'c1',
      title: 'Updated Title',
      isStarred: true,
      gizmoId: 'gem-1',
    });
    expect(optimisticIndex.pages[0]?.items[1]?.title).toBe('Chat c2');

    const optimisticSearch = client.getQueryData<InfiniteData<ConversationPage>>(searchKey)!;
    expect(optimisticSearch.pages[0]?.items[0]).toMatchObject({
      id: 'c1',
      title: 'Updated Title',
      isStarred: true,
      gizmoId: 'gem-1',
    });

    expect(client.getQueryData<ConversationDetail>(detailKey)?.title).toBe('Updated Title');
    expect(client.getQueryData(emptyIndexKey)).toBeUndefined();

    resolvePatch();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.patchConversation).toHaveBeenCalledWith('c1', {
      title: 'Updated Title',
      isStarred: true,
      gizmoId: 'gem-1',
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: conversationKeys.all });
  });

  it('optimistically removes conversations when isVisible is false across index and search caches', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const searchKey = conversationKeys.searchFor('u/0', 'hide');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [makePage({ items: [makeSummary('c1'), makeSummary('c2')], total: 2 })],
      pageParams: [null],
    });
    client.setQueryData<InfiniteData<ConversationPage>>(searchKey, {
      pages: [makePage({ items: [makeSummary('c1')], total: 1 })],
      pageParams: [null],
    });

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

    act(() => {
      result.current.mutate({ id: 'c1', patch: { isVisible: false } });
    });

    await waitFor(() => {
      expect(
        client
          .getQueryData<InfiniteData<ConversationPage>>(indexKey)
          ?.pages[0]?.items.map((item) => item.id),
      ).toEqual(['c2']);
    });
    expect(client.getQueryData<InfiniteData<ConversationPage>>(searchKey)?.pages[0]?.items).toEqual(
      [],
    );

    resolvePatch();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('rolls back index, search, and cached detail when patchConversation rejects', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const searchKey = conversationKeys.searchFor('u/0', 'err');
    const detailKey = conversationKeys.detail('c1');

    const initialIndex: InfiniteData<ConversationPage> = {
      pages: [makePage({ items: [makeSummary('c1', { title: 'Before' })], total: 1 })],
      pageParams: [null],
    };
    const initialSearch: InfiniteData<ConversationPage> = {
      pages: [makePage({ items: [makeSummary('c1', { title: 'Before' })], total: 1 })],
      pageParams: [null],
    };
    const initialDetail = makeDetail('c1', { title: 'Before Detail' });

    client.setQueryData(indexKey, initialIndex);
    client.setQueryData(searchKey, initialSearch);
    client.setQueryData(detailKey, initialDetail);

    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    mocks.patchConversation.mockRejectedValueOnce(new Error('patch failed'));

    const { result } = renderHook(() => useConversationPatch(), {
      wrapper: makeWrapper(client),
    });

    await expect(
      act(async () => {
        await result.current.mutateAsync({ id: 'c1', patch: { title: 'After' } });
      }),
    ).rejects.toThrow('patch failed');

    expect(client.getQueryData(indexKey)).toEqual(initialIndex);
    expect(client.getQueryData(searchKey)).toEqual(initialSearch);
    expect(client.getQueryData(detailKey)).toEqual(initialDetail);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: conversationKeys.all });
  });

  it('rolls back index without writing to detail cache when previousDetail is undefined', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const detailKey = conversationKeys.detail('c1');

    const initialIndex: InfiniteData<ConversationPage> = {
      pages: [makePage({ items: [makeSummary('c1', { title: 'Before' })], total: 1 })],
      pageParams: [null],
    };
    client.setQueryData(indexKey, initialIndex);

    mocks.patchConversation.mockRejectedValueOnce(new Error('patch failed'));

    const { result } = renderHook(() => useConversationPatch(), {
      wrapper: makeWrapper(client),
    });

    await expect(
      act(async () => {
        await result.current.mutateAsync({ id: 'c1', patch: { title: 'After' } });
      }),
    ).rejects.toThrow('patch failed');

    expect(client.getQueryData(indexKey)).toEqual(initialIndex);
    expect(client.getQueryState(detailKey)).toBeUndefined();
  });

  it('preserves existing title and cached detail when patching only isStarred', async () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const detailKey = conversationKeys.detail('c1');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [makePage({ items: [makeSummary('c1', { title: 'Keep Me' })], total: 1 })],
      pageParams: [null],
    });
    client.setQueryData(detailKey, makeDetail('c1', { title: 'Keep Detail' }));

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

    act(() => {
      result.current.mutate({ id: 'c1', patch: { isStarred: true } });
    });

    await waitFor(() => {
      const data = client.getQueryData<InfiniteData<ConversationPage>>(indexKey);
      expect(data?.pages[0]?.items[0]?.isStarred).toBe(true);
    });

    const data = client.getQueryData<InfiniteData<ConversationPage>>(indexKey)!;
    expect(data.pages[0]?.items[0]?.title).toBe('Keep Me');
    expect(client.getQueryData<ConversationDetail>(detailKey)?.title).toBe('Keep Detail');

    resolvePatch();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });
});
