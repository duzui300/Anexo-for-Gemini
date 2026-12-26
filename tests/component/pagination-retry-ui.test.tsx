import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type * as ConversationsModule from '../../src/gemini/conversations';
import type { ConversationPage } from '../../src/gemini/conversations';
import type { ConversationSummary } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  listConversationPage: vi.fn(),
  searchConversationPage: vi.fn(async (): Promise<ConversationPage> => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 0,
    cursor: null,
    status: 'ok',
  })),
}));

vi.mock('@/gemini/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof ConversationsModule>();
  return {
    ...actual,
    listConversationPage: mocks.listConversationPage,
    searchConversationPage: mocks.searchConversationPage,
  };
});

import { ConversationSection } from '../../src/app/sidebar/ConversationSection';
import { SessionBoard } from '../../src/app/overlay/SessionBoard';
import { useConversationIndex } from '../../src/features/conversations/hooks';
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

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  readonly callback: IntersectionObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    MockIntersectionObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  trigger(isIntersecting: boolean): void {
    if (this.disconnected) return;
    const entries = this.observed.map(
      (target) => ({ isIntersecting, target }) as IntersectionObserverEntry,
    );
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

const originalIntersectionObserver = globalThis.IntersectionObserver;

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
    },
  });
}

beforeEach(() => {
  history.replaceState({}, '', '/u/0/app');
  mocks.listConversationPage.mockReset();
  mocks.searchConversationPage.mockClear();
  MockIntersectionObserver.instances = [];
  globalThis.IntersectionObserver =
    MockIntersectionObserver as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  globalThis.IntersectionObserver = originalIntersectionObserver;
  history.replaceState({}, '', '/');
});

describe('useConversationIndex pagination pause and retry', () => {
  it('preserves cursor, keeps hasNextPage true, and pauses pagination on timeout and offline', async () => {
    const client = makeQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    mocks.listConversationPage
      .mockResolvedValueOnce({
        items: [makeSummary('c1'), makeSummary('c2')],
        total: 4,
        offset: 0,
        limit: 40,
        cursor: 'c2',
        status: 'ok',
      })
      .mockResolvedValueOnce({
        items: [],
        total: 4,
        offset: 2,
        limit: 40,
        cursor: 'c2',
        status: 'timeout',
      })
      .mockResolvedValueOnce({
        items: [],
        total: 4,
        offset: 2,
        limit: 40,
        cursor: 'c2',
        status: 'offline',
      })
      .mockResolvedValueOnce({
        items: [makeSummary('c3'), makeSummary('c4')],
        total: 4,
        offset: 2,
        limit: 40,
        cursor: null,
        status: 'exhausted',
      });

    const { result } = renderHook(() => useConversationIndex(true), { wrapper });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.paginationPaused).toBe(false);

    // Page 2 times out -> cursor preserved, hasNextPage stays true, paginationPaused is true.
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.pageStatus).toBe('timeout'));
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.paginationPaused).toBe(true);
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'c2', account: 'u/0' }),
    );

    // Retry while offline -> still paused with preserved cursor.
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.pageStatus).toBe('offline'));
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.paginationPaused).toBe(true);
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'c2', account: 'u/0' }),
    );

    // Retry succeeds -> loads remaining items and finishes.
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.pageStatus).toBe('exhausted'));
    expect(result.current.hasNextPage).toBe(false);
    expect(result.current.paginationPaused).toBe(false);
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'c2', account: 'u/0' }),
    );
  });
});

describe('ConversationSection pagination retry control', () => {
  it('pauses automatic intersection fetches on timeout/offline and exposes a working inline retry button', () => {
    const client = makeQueryClient();
    client.setQueryData(conversationKeys.indexFor('u/0'), {
      pages: [
        {
          items: [makeSummary('c1')],
          total: 2,
          offset: 0,
          limit: 40,
          cursor: 'c1',
          status: 'ok',
        },
        {
          items: [],
          total: 2,
          offset: 1,
          limit: 40,
          cursor: 'c1',
          status: 'timeout',
        },
      ],
      pageParams: [null, 'c1'],
    });

    const onLoadMore = vi.fn();
    const onRetry = vi.fn();
    const { getByRole, rerender } = render(
      <QueryClientProvider client={client}>
        <ConversationSection
          items={[makeSummary('c1')]}
          total={2}
          loading={false}
          error={null}
          hasNextPage={true}
          isFetchingNextPage={false}
          onLoadMore={onLoadMore}
          onRetry={onRetry}
          searchQuery=""
          selected="all"
          knownConversationIds={['c1']}
          folders={{}}
          assignments={{}}
          bulkEnabled={false}
          exportEnabled={false}
        />
      </QueryClientProvider>,
    );

    // Observer is not attached while pagination is paused.
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    expect(onLoadMore).not.toHaveBeenCalled();

    const retryButton = getByRole('button', { name: 'Retry' });
    fireEvent.click(retryButton);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();

    // Offline status also pauses automatic intersection fetches and keeps Retry visible.
    rerender(
      <QueryClientProvider client={client}>
        <ConversationSection
          items={[makeSummary('c1')]}
          total={2}
          loading={false}
          error={null}
          hasNextPage={true}
          isFetchingNextPage={false}
          pageStatus="offline"
          onLoadMore={onLoadMore}
          onRetry={onRetry}
          searchQuery=""
          selected="all"
          knownConversationIds={['c1']}
          folders={{}}
          assignments={{}}
          bulkEnabled={false}
          exportEnabled={false}
        />
      </QueryClientProvider>,
    );
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    fireEvent.click(getByRole('button', { name: 'Retry' }));
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});

describe('SessionBoard pagination retry control', () => {
  it('pauses automatic intersection fetches after a timeout and retries fetchNextPage with the preserved cursor', async () => {
    const client = makeQueryClient();
    mocks.listConversationPage
      .mockResolvedValueOnce({
        items: [makeSummary('b1', 'Board chat 1')],
        total: 2,
        offset: 0,
        limit: 40,
        cursor: 'b1',
        status: 'ok',
      })
      .mockResolvedValueOnce({
        items: [],
        total: 2,
        offset: 1,
        limit: 40,
        cursor: 'b1',
        status: 'timeout',
      })
      .mockResolvedValueOnce({
        items: [makeSummary('b2', 'Board chat 2')],
        total: 2,
        offset: 1,
        limit: 40,
        cursor: null,
        status: 'exhausted',
      });

    const { findByText, findByRole, queryByRole } = render(
      <QueryClientProvider client={client}>
        <SessionBoard onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    await findByText('Board chat 1');
    expect(mocks.listConversationPage).toHaveBeenCalledTimes(1);

    // First intersection triggers page 2, which times out and preserves cursor 'b1'.
    const activeObserver = MockIntersectionObserver.instances.at(-1)!;
    expect(activeObserver).toBeDefined();
    act(() => {
      activeObserver.trigger(true);
    });

    const retryButton = await findByRole('button', { name: 'Retry' });
    expect(mocks.listConversationPage).toHaveBeenCalledTimes(2);
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'b1', account: 'u/0' }),
    );

    // Existing observer is disconnected so a visible sentinel cannot loop automatically.
    expect(activeObserver.disconnected).toBe(true);
    act(() => {
      activeObserver.trigger(true);
    });
    expect(mocks.listConversationPage).toHaveBeenCalledTimes(2);

    // Clicking Retry invokes fetchNextPage with the preserved cursor 'b1' and loads page 2.
    fireEvent.click(retryButton);
    await findByText('Board chat 2');
    expect(mocks.listConversationPage).toHaveBeenCalledTimes(3);
    expect(mocks.listConversationPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'b1', account: 'u/0' }),
    );
    await waitFor(() => expect(queryByRole('button', { name: 'Retry' })).toBeNull());
  });
});
