import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ConversationPage } from '@/gemini/conversations';
import type { ConversationDetail, ConversationSummary } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  listConversationPage: vi.fn(),
  searchConversationPage: vi.fn(),
  getConversation: vi.fn(),
  useCurrentAccountKey: vi.fn(() => 'u/0'),
}));

vi.mock('@/gemini/conversations', () => ({
  listConversationPage: mocks.listConversationPage,
  searchConversationPage: mocks.searchConversationPage,
  getConversation: mocks.getConversation,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentAccountKey: mocks.useCurrentAccountKey,
}));

import {
  conversationItems,
  removeConversationsFromQueryCache,
  useConversationDetail,
  useConversationIndexPageStatus,
  useConversationSearch,
} from '@/features/conversations/hooks';
import { conversationKeys } from '@/features/conversations/query-keys';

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
    },
  });
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  mocks.listConversationPage.mockReset();
  mocks.searchConversationPage.mockReset();
  mocks.getConversation.mockReset();
  mocks.useCurrentAccountKey.mockReset().mockReturnValue('u/0');
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useConversationIndexPageStatus', () => {
  it('returns null when rendered outside a QueryClientProvider', () => {
    const { result } = renderHook(() => useConversationIndexPageStatus());
    expect(result.current).toBeNull();
  });

  it('tracks the last index page status for the active account and updates on cache or account changes', () => {
    const client = makeQueryClient();
    const { result, rerender } = renderHook(() => useConversationIndexPageStatus(), {
      wrapper: makeWrapper(client),
    });

    expect(result.current).toBeNull();

    act(() => {
      client.setQueryData<InfiniteData<ConversationPage>>(conversationKeys.indexFor('u/0'), {
        pages: [makePage({ status: 'ok' }), makePage({ status: 'timeout' })],
        pageParams: [null, 'c1'],
      });
    });
    expect(result.current).toBe('timeout');

    act(() => {
      client.setQueryData<InfiniteData<ConversationPage>>(conversationKeys.indexFor('u/1'), {
        pages: [makePage({ status: 'offline' })],
        pageParams: [null],
      });
    });
    expect(result.current).toBe('timeout');

    mocks.useCurrentAccountKey.mockReturnValue('u/1');
    rerender();
    expect(result.current).toBe('offline');
  });
});

describe('useConversationDetail', () => {
  it('stays disabled when id is null or enabled is false', () => {
    const client = makeQueryClient();

    const { result: nullIdResult } = renderHook(() => useConversationDetail(null), {
      wrapper: makeWrapper(client),
    });
    expect(nullIdResult.current.fetchStatus).toBe('idle');

    const { result: disabledResult } = renderHook(() => useConversationDetail('conv-1', false), {
      wrapper: makeWrapper(client),
    });
    expect(disabledResult.current.fetchStatus).toBe('idle');
    expect(mocks.getConversation).not.toHaveBeenCalled();
  });

  it('fetches and caches conversation details when id is provided and enabled', async () => {
    const detail = makeDetail('conv-42', { title: 'Architecture Review' });
    mocks.getConversation.mockResolvedValueOnce(detail);

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationDetail('conv-42'), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.getConversation).toHaveBeenCalledWith('conv-42');
    expect(result.current.data).toEqual(detail);
    expect(client.getQueryData(conversationKeys.detail('conv-42'))).toEqual(detail);
  });
});

describe('useConversationSearch', () => {
  it('does not query when the search string is empty or whitespace-only', () => {
    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationSearch('   '), {
      wrapper: makeWrapper(client),
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(mocks.searchConversationPage).not.toHaveBeenCalled();
  });

  it('trims the query, passes active account and abort signal, and paginates with cursor', async () => {
    mocks.useCurrentAccountKey.mockReturnValue('u/2');
    mocks.searchConversationPage
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('s1', { account: 'u/2' })],
          total: 2,
          cursor: 's1',
          status: 'ok',
        }),
      )
      .mockResolvedValueOnce(
        makePage({
          items: [makeSummary('s2', { account: 'u/2' })],
          total: 2,
          offset: 1,
          cursor: null,
          status: 'exhausted',
        }),
      );

    const client = makeQueryClient();
    const { result } = renderHook(() => useConversationSearch('  release notes  '), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(mocks.searchConversationPage).toHaveBeenNthCalledWith(
      1,
      'release notes',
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
      'release notes',
      's1',
      expect.objectContaining({ account: 'u/2', signal: expect.any(AbortSignal) }),
    );
    expect(result.current.hasNextPage).toBe(false);
    expect(conversationItems(result.current.data).map((item) => item.id)).toEqual(['s1', 's2']);
  });
});

describe('conversationItems', () => {
  it('returns an empty array when data is undefined', () => {
    expect(conversationItems(undefined)).toEqual([]);
  });

  it('flattens pages and deduplicates repeated conversation ids while preserving order', () => {
    const first = makeSummary('c1', { title: 'Original c1' });
    const duplicate = makeSummary('c1', { title: 'Duplicate c1' });
    const second = makeSummary('c2');
    const third = makeSummary('c3');

    const items = conversationItems({
      pages: [makePage({ items: [first, second] }), makePage({ items: [duplicate, third] })],
      pageParams: [null, 'c2'],
    });

    expect(items).toEqual([first, second, third]);
  });
});

describe('removeConversationsFromQueryCache', () => {
  it('evicts conversations across index, search, and detail caches while repairing cursors', () => {
    const client = makeQueryClient();
    const indexKey = conversationKeys.indexFor('u/0');
    const searchKey = conversationKeys.searchFor('u/0', 'roadmap');
    const otherSearchKey = conversationKeys.searchFor('u/1', 'roadmap');
    const detailRemovedKey = conversationKeys.detail('c2');
    const detailKeptKey = conversationKeys.detail('c1');

    client.setQueryData<InfiniteData<ConversationPage>>(indexKey, {
      pages: [
        makePage({
          items: [makeSummary('c1'), makeSummary('c2')],
          total: 3,
          cursor: 'c2',
          liveItemCount: 2,
        }),
        makePage({
          items: [makeSummary('c3')],
          total: 3,
          offset: 2,
          cursor: 'cache:c3',
          liveItemCount: 0,
        }),
      ],
      pageParams: [null, 'c2'],
    });

    client.setQueryData<InfiniteData<ConversationPage>>(searchKey, {
      pages: [
        makePage({
          items: [makeSummary('c1'), makeSummary('c2')],
          total: 2,
          cursor: 'c2',
        }),
      ],
      pageParams: [null],
    });

    client.setQueryData<InfiniteData<ConversationPage>>(otherSearchKey, {
      pages: [
        makePage({
          items: [makeSummary('c9', { account: 'u/1' })],
          total: null,
          cursor: null,
        }),
      ],
      pageParams: [null],
    });

    client.setQueryData(detailRemovedKey, makeDetail('c2'));
    client.setQueryData(detailKeptKey, makeDetail('c1'));

    removeConversationsFromQueryCache(client, ['c2', 'c3']);

    const nextIndex = client.getQueryData<InfiniteData<ConversationPage>>(indexKey)!;
    expect(nextIndex.pages[0]?.items.map((item) => item.id)).toEqual(['c1']);
    expect(nextIndex.pages[0]?.total).toBe(2);
    expect(nextIndex.pages[0]?.cursor).toBe('c1');
    expect(nextIndex.pages[0]?.liveItemCount).toBe(1);
    expect(nextIndex.pages[1]?.items).toEqual([]);
    expect(nextIndex.pages[1]?.total).toBe(2);
    expect(nextIndex.pages[1]?.cursor).toBe('cache:');

    const nextSearch = client.getQueryData<InfiniteData<ConversationPage>>(searchKey)!;
    expect(nextSearch.pages[0]?.items.map((item) => item.id)).toEqual(['c1']);
    expect(nextSearch.pages[0]?.total).toBe(1);
    expect(nextSearch.pages[0]?.cursor).toBe('c1');

    const untouchedSearch = client.getQueryData<InfiniteData<ConversationPage>>(otherSearchKey)!;
    expect(untouchedSearch.pages[0]?.items.map((item) => item.id)).toEqual(['c9']);
    expect(untouchedSearch.pages[0]?.total).toBeNull();

    expect(client.getQueryState(detailRemovedKey)).toBeUndefined();
    expect(client.getQueryData(detailKeptKey)).toEqual(makeDetail('c1'));
  });
});
