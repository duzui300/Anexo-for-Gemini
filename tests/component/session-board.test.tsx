import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { Folder } from '@/data/schema';
import type { ConversationPage, ConversationPageStatus } from '@/gemini/conversations';
import { GeminiApiError } from '@/gemini/conversations';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import type { ConversationSummary } from '@/types/conversation';
import { dispatchTrustedKeyDown } from './helpers';

const NOW = new Date(2026, 9, 24, 15, 30).getTime();

function dayAt(daysAgo: number): number {
  const date = new Date(NOW);
  date.setDate(date.getDate() - daysAgo);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

interface MockInfiniteQueryState {
  data: { pages: ConversationPage[] } | undefined;
  isPending: boolean;
  isFetching: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  paginationPaused: boolean;
  fetchNextPage: ReturnType<typeof vi.fn>;
  refetch: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => {
  const indexQuery: MockInfiniteQueryState = {
    data: undefined,
    isPending: false,
    isFetching: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    paginationPaused: false,
    fetchNextPage: vi.fn(async () => ({ data: undefined })),
    refetch: vi.fn(async () => ({})),
  };

  const searchQuery: MockInfiniteQueryState = {
    data: undefined,
    isPending: false,
    isFetching: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    paginationPaused: false,
    fetchNextPage: vi.fn(async () => ({ data: undefined })),
    refetch: vi.fn(async () => ({})),
  };

  return {
    indexQuery,
    searchQuery,
    lastSearchQuery: '',
    currentConversationId: 'c-work' as string | null,
    dispatchAndCommit: vi.fn(async () => ({})),
    copilotProps: null as Record<string, unknown> | null,
  };
});

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: (data: { pages?: ConversationPage[] } | undefined) => {
    if (!data?.pages) return [];
    const seen = new Set<string>();
    const result: ConversationSummary[] = [];
    for (const page of data.pages) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        result.push(item);
      }
    }
    return result;
  },
  lastConversationPageStatus: (
    data: { pages?: ConversationPage[] } | undefined,
  ): ConversationPageStatus | null => data?.pages?.at(-1)?.status ?? null,
  isPaginationPausedStatus: (status: ConversationPageStatus | null | undefined): boolean =>
    status === 'timeout' || status === 'offline',
  useConversationIndex: () => mocks.indexQuery,
  useConversationSearch: (query: string) => {
    mocks.lastSearchQuery = query;
    return mocks.searchQuery;
  },
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.currentConversationId,
}));

vi.mock('../../src/app/overlay/SessionCopilot', async () => {
  const React = await import('react');
  return {
    SessionCopilot: (props: Record<string, unknown> & { onClose: () => void }) => {
      mocks.copilotProps = props;
      return React.createElement(
        'aside',
        { 'data-testid': 'mock-session-copilot' },
        React.createElement(
          'button',
          { type: 'button', onClick: props.onClose },
          'Close mock copilot',
        ),
      );
    },
  };
});

import { SessionBoard } from '@/app/overlay/SessionBoard';

const DRAG_MIME = 'application/x-anexo-conversation-ids';

interface ObserverRecord {
  callback: IntersectionObserverCallback;
  elements: Set<Element>;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
}

const observerRecords: ObserverRecord[] = [];
const originalIntersectionObserver = globalThis.IntersectionObserver;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalLocation = window.location;

function installJsdomStubs() {
  observerRecords.length = 0;

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds = [0];
    private readonly record: ObserverRecord;

    constructor(callback: IntersectionObserverCallback) {
      this.record = {
        callback,
        elements: new Set<Element>(),
        disconnect: vi.fn(() => {
          this.record.elements.clear();
        }),
      };
      observerRecords.push(this.record);
    }

    observe(element: Element): void {
      this.record.elements.add(element);
    }

    unobserve(element: Element): void {
      this.record.elements.delete(element);
    }

    disconnect(): void {
      this.record.disconnect();
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    cb(0);
    return 1;
  });
}

function triggerIntersection(isIntersecting: boolean) {
  const record = observerRecords.at(-1);
  if (!record) throw new Error('Expected an active IntersectionObserver');
  const target = [...record.elements][0];
  if (!target) throw new Error('Expected an observed sentinel element');
  act(() => {
    record.callback(
      [{ isIntersecting, target } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
}

function createDataTransfer(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    get types(): string[] {
      return [...store.keys()];
    },
    setData(type: string, value: string) {
      store.set(type, value);
    },
    getData(type: string) {
      return store.get(type) ?? '';
    },
  };
}

function makeConversation(
  id: string,
  title: string,
  updateTime: number | null,
): ConversationSummary {
  return {
    id,
    title,
    createTime: updateTime,
    updateTime,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    account: 'u/0',
  };
}

function makePage(
  items: ConversationSummary[],
  overrides: Partial<ConversationPage> = {},
): ConversationPage {
  return {
    items,
    offset: 0,
    limit: 40,
    total: items.length,
    cursor: null,
    status: 'ok',
    ...overrides,
  };
}

function makeFolders(): Record<string, Folder> {
  return {
    'f-work': {
      id: 'f-work',
      name: 'Work',
      color: 'blue',
      parentId: null,
      order: 0,
      createdAt: 1,
      updatedAt: 1,
    },
    'f-projects': {
      id: 'f-projects',
      name: 'Projects',
      color: 'purple',
      parentId: 'f-work',
      order: 1,
      createdAt: 2,
      updatedAt: 2,
    },
    'f-personal': {
      id: 'f-personal',
      name: 'Personal',
      color: 'green',
      parentId: null,
      order: 2,
      createdAt: 3,
      updatedAt: 3,
    },
  };
}

function seedBoardState() {
  const db = createDefaultDb(NOW);
  db.settings.features.sidebar = true;
  db.settings.features.notes = true;
  db.settings.features.bookmarks = true;
  db.settings.features.bulk = true;
  db.folders = makeFolders();
  db.conversationFolders = {
    'c-work': 'f-work',
    'c-nested': 'f-projects',
    'c-personal': 'f-personal',
  };
  db.notes.n1 = {
    id: 'n1',
    conversationId: 'c-work',
    messageId: 'm1',
    messageIndex: 0,
    role: 'assistant',
    anchorText: 'Sprint retro',
    text: 'Follow up with QA',
    conversationTitle: 'Work roadmap',
    createdAt: dayAt(0),
    updatedAt: dayAt(0),
    orphaned: false,
  };
  db.bookmarks.b1 = {
    id: 'b1',
    conversationId: 'c-nested',
    messageId: 'm2',
    messageIndex: 1,
    role: 'assistant',
    preview: 'Architecture diagram',
    conversationTitle: 'Nested project spec',
    createdAt: dayAt(1),
  };
  useDbStore.setState({ db, hydrated: true, error: null });

  const items = [
    makeConversation('c-work', 'Work roadmap', dayAt(0)),
    makeConversation('c-nested', 'Nested project spec', dayAt(1)),
    makeConversation('c-personal', 'Weekend recipes', dayAt(2)),
    makeConversation('c-unfiled', 'Unfiled scratchpad', dayAt(0)),
  ];

  mocks.indexQuery.data = {
    pages: [makePage(items)],
  };
  mocks.indexQuery.isPending = false;
  mocks.indexQuery.isFetching = false;
  mocks.indexQuery.error = null;
  mocks.indexQuery.hasNextPage = false;
  mocks.indexQuery.isFetchingNextPage = false;
  mocks.indexQuery.paginationPaused = false;
  mocks.indexQuery.fetchNextPage = vi.fn(async () => ({ data: mocks.indexQuery.data }));
  mocks.indexQuery.refetch = vi.fn(async () => ({}));

  mocks.searchQuery.data = undefined;
  mocks.searchQuery.isPending = false;
  mocks.searchQuery.isFetching = false;
  mocks.searchQuery.error = null;
  mocks.searchQuery.hasNextPage = false;
  mocks.searchQuery.isFetchingNextPage = false;
  mocks.searchQuery.paginationPaused = false;
  mocks.searchQuery.fetchNextPage = vi.fn(async () => ({ data: mocks.searchQuery.data }));
  mocks.searchQuery.refetch = vi.fn(async () => ({}));

  mocks.lastSearchQuery = '';
  mocks.currentConversationId = 'c-work';
  mocks.dispatchAndCommit.mockReset();
  mocks.dispatchAndCommit.mockResolvedValue({});
  mocks.copilotProps = null;
}

beforeEach(() => {
  installJsdomStubs();
  seedBoardState();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalIntersectionObserver) {
    vi.stubGlobal('IntersectionObserver', originalIntersectionObserver);
  } else {
    vi.unstubAllGlobals();
  }
  window.requestAnimationFrame = originalRequestAnimationFrame;
  if (window.location !== originalLocation) {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
  }
  useDbStore.setState({ db: createDefaultDb(), hydrated: false, error: null });
});

describe('SessionBoard scopes and rail filtering', () => {
  it('switches scopes across all, unfiled, and nested folders, filters rail folders, and resets stale scope', () => {
    render(<SessionBoard onClose={vi.fn()} />);

    const rail = document.querySelector<HTMLElement>('.ax-board__rail')!;
    const main = document.querySelector<HTMLElement>('.ax-board__main')!;

    // Default scope is all chats (4 cards).
    expect(
      within(main).getByRole('heading', { level: 3, name: t('sidebar.allChats') }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(4);

    // Unfiled scope shows only the unfiled conversation.
    fireEvent.click(within(rail).getByRole('button', { name: new RegExp(t('sidebar.unfiled')) }));
    expect(
      within(main).getByRole('heading', { level: 3, name: t('sidebar.unfiled') }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Unfiled scratchpad' })).toBeInTheDocument();

    // Parent folder scope includes descendant folder conversations.
    fireEvent.click(rail.querySelector<HTMLButtonElement>('button[title="Work"]')!);
    expect(within(main).getByRole('heading', { level: 3, name: 'Work' })).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Work roadmap' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Nested project spec' })).toBeInTheDocument();

    // Nested child folder scope shows only its own conversation.
    fireEvent.click(rail.querySelector<HTMLButtonElement>('button[title="Work / Projects"]')!);
    expect(
      within(main).getByRole('heading', { level: 3, name: 'Work / Projects' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Nested project spec' })).toBeInTheDocument();

    // Rail folder filter filters by fullPath and displays empty state when unmatched.
    const railFilter = within(rail).getByLabelText(t('board.folderFilter'));
    fireEvent.change(railFilter, { target: { value: 'pers' } });
    expect(rail.querySelector('button[title="Personal"]')).not.toBeNull();
    expect(rail.querySelector('button[title="Work"]')).toBeNull();

    fireEvent.change(railFilter, { target: { value: 'nonexistent' } });
    expect(within(rail).getByText(t('board.noFolders'))).toBeInTheDocument();

    // Removing the active folder from db.folders resets the stale scope back to 'all'.
    act(() => {
      const current = useDbStore.getState().db;
      const nextFolders = { ...current.folders };
      delete nextFolders['f-projects'];
      useDbStore.setState({ db: { ...current, folders: nextFolders } });
    });

    expect(
      within(main).getByRole('heading', { level: 3, name: t('sidebar.allChats') }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });

  it('renders empty folders hint in the rail when db has no folders', () => {
    const db = useDbStore.getState().db;
    useDbStore.setState({ db: { ...db, folders: {} } });

    render(<SessionBoard onClose={vi.fn()} />);

    const rail = document.querySelector<HTMLElement>('.ax-board__rail')!;
    expect(within(rail).queryByLabelText(t('board.folderFilter'))).toBeNull();
    expect(within(rail).getByText(new RegExp(t('sidebar.emptyFolders')))).toBeInTheDocument();
  });
});

describe('SessionBoard debounced search and filter chips', () => {
  it('filters locally while debounce is pending, merges server search results after debounce, and clears filter chips', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    mocks.searchQuery.data = {
      pages: [makePage([makeConversation('c-server', 'Roadmap from server', dayAt(0))])],
    };
    mocks.searchQuery.isFetching = true;

    render(<SessionBoard onClose={vi.fn()} />);

    const searchInput = screen.getByLabelText(t('board.search'));
    fireEvent.change(searchInput, { target: { value: 'roadmap' } });

    // Before 220ms debounce: immediate local filtering only, server item not yet merged.
    expect(mocks.lastSearchQuery).toBe('');
    expect(screen.getByText(t('sidebar.searchResults', { query: 'roadmap' }))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Work roadmap' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Roadmap from server' })).not.toBeInTheDocument();
    expect(screen.queryByText(t('board.searching'))).not.toBeInTheDocument();

    // Advance past 220ms debounce: server search query activates and merges server results.
    act(() => {
      vi.advanceTimersByTime(230);
    });

    expect(mocks.lastSearchQuery).toBe('roadmap');
    expect(screen.getByText(t('board.searching'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Work roadmap' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roadmap from server' })).toBeInTheDocument();

    // Clear filters resets query, notesOnly, and bookmarksOnly.
    fireEvent.click(screen.getByRole('button', { name: t('board.clearFilters') }));
    act(() => {
      vi.advanceTimersByTime(230);
    });
    expect(searchInput).toHaveValue('');
    expect(screen.getAllByRole('article')).toHaveLength(4);

    // Filter chips: notes only, bookmarks only, combined empty state, and clearFilters.
    const notesChip = screen.getByRole('button', { name: t('board.notes') });
    const bookmarksChip = screen.getByRole('button', { name: t('board.bookmarks') });

    fireEvent.click(notesChip);
    expect(notesChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Work roadmap' })).toBeInTheDocument();

    fireEvent.click(bookmarksChip);
    expect(bookmarksChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(screen.getByText(t('board.empty'))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('board.clearFilters') }));
    expect(notesChip).toHaveAttribute('aria-pressed', 'false');
    expect(bookmarksChip).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });

  it('hides and resets notes, bookmarks, and bulk controls when their feature flags are disabled', () => {
    render(<SessionBoard onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: t('board.notes') }));
    expect(screen.getAllByRole('article')).toHaveLength(1);

    act(() => {
      const current = useDbStore.getState().db;
      useDbStore.setState({
        db: {
          ...current,
          settings: {
            ...current.settings,
            features: {
              ...current.settings.features,
              notes: false,
              bookmarks: false,
              bulk: false,
            },
          },
        },
      });
    });

    expect(screen.queryByRole('button', { name: t('board.notes') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('board.bookmarks') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('sidebar.select') })).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });
});

describe('SessionBoard infinite scroll, re-entrancy guards, and errors', () => {
  it('triggers loadMore via IntersectionObserver and scroll while enforcing re-entrancy guards', async () => {
    let resolveFirst!: (value: { data: { pages: ConversationPage[] } }) => void;
    const fetchNextPage = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ data: { pages: ConversationPage[] } }>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        data: { pages: [makePage([], { total: 4 })] },
      });

    mocks.indexQuery.hasNextPage = true;
    mocks.indexQuery.fetchNextPage = fetchNextPage;

    render(<SessionBoard onClose={vi.fn()} />);

    // First trigger via IntersectionObserver.
    triggerIntersection(true);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    // Second trigger while first request is still in-flight queues one follow-up call.
    const scroller = document.querySelector<HTMLElement>('.ax-board__main')!;
    Object.defineProperty(scroller, 'scrollTop', { value: 450, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });

    fireEvent.scroll(scroller);
    triggerIntersection(true);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    // Resolving the first request flushes the queued follow-up once via queueMicrotask.
    await act(async () => {
      resolveFirst({ data: { pages: [makePage([], { total: 4, cursor: 'c2' })] } });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchNextPage).toHaveBeenCalledTimes(2);
  });

  it('cancels queued follow-up when a page returns a paused status and supports manual paused retry', async () => {
    let resolveFirst!: (value: { data: { pages: ConversationPage[] } }) => void;
    const fetchNextPage = vi.fn().mockImplementationOnce(
      () =>
        new Promise<{ data: { pages: ConversationPage[] } }>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    mocks.indexQuery.hasNextPage = true;
    mocks.indexQuery.fetchNextPage = fetchNextPage;

    const { rerender } = render(<SessionBoard onClose={vi.fn()} />);

    triggerIntersection(true);
    triggerIntersection(true);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({
        data: { pages: [makePage([], { total: 4, cursor: 'c2', status: 'timeout' })] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Timeout status clears pendingMoreRef, so no automatic second fetch occurs.
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    // When paginationPaused is true, sentinel shows a manual Retry button calling loadMore(true).
    mocks.indexQuery.paginationPaused = true;
    fetchNextPage.mockResolvedValueOnce({
      data: { pages: [makePage([], { total: 4 })] },
    });
    rerender(<SessionBoard onClose={vi.fn()} />);

    const retryButton = screen.getByRole('button', { name: t('sidebar.retry') });
    fireEvent.click(retryButton);
    expect(fetchNextPage).toHaveBeenCalledTimes(2);
  });

  it('renders 401, 429, and generic error messages with working retry buttons', () => {
    mocks.indexQuery.data = { pages: [makePage([])] };
    mocks.indexQuery.error = new GeminiApiError(401, 'Unauthorized');

    const { rerender } = render(<SessionBoard onClose={vi.fn()} />);

    expect(screen.getByText(t('sidebar.signIn'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(mocks.indexQuery.refetch).toHaveBeenCalledTimes(1);

    mocks.indexQuery.error = new GeminiApiError(429, 'Too many requests');
    rerender(<SessionBoard onClose={vi.fn()} />);
    expect(screen.getByText(t('sidebar.rateLimited'))).toBeInTheDocument();

    mocks.indexQuery.error = new Error('Network down');
    rerender(<SessionBoard onClose={vi.fn()} />);
    expect(screen.getByText(t('sidebar.loadFailed'))).toBeInTheDocument();
  });

  it('shows inline retry when items exist with an error and loading skeleton when pending', () => {
    mocks.indexQuery.error = new Error('Background refresh failed');
    const { rerender } = render(<SessionBoard onClose={vi.fn()} />);

    expect(screen.getAllByRole('article')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(mocks.indexQuery.refetch).toHaveBeenCalledTimes(1);

    mocks.indexQuery.error = null;
    mocks.indexQuery.data = undefined;
    mocks.indexQuery.isPending = true;
    rerender(<SessionBoard onClose={vi.fn()} />);

    expect(screen.getByLabelText(t('sidebar.loading'))).toBeInTheDocument();
  });
});

describe('SessionBoard copilot toggle and sidebar feature flag', () => {
  it('mounts and unmounts SessionCopilot on toggle and auto-closes board when sidebar feature is disabled', () => {
    const onClose = vi.fn();
    render(<SessionBoard onClose={onClose} />);

    const copilotButton = screen.getByRole('button', { name: t('board.copilot') });
    expect(copilotButton).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('mock-session-copilot')).toBeNull();

    fireEvent.click(copilotButton);
    expect(copilotButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();
    expect(mocks.copilotProps?.activeConversationId).toBe('c-work');
    expect((mocks.copilotProps?.conversations as ConversationSummary[]).length).toBe(4);

    // Closing via SessionCopilot's onClose unmounts it.
    fireEvent.click(screen.getByRole('button', { name: 'Close mock copilot' }));
    expect(screen.queryByTestId('mock-session-copilot')).toBeNull();
    expect(copilotButton).toHaveAttribute('aria-pressed', 'false');

    // Re-open and toggle off via header button.
    fireEvent.click(copilotButton);
    expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();
    fireEvent.click(copilotButton);
    expect(screen.queryByTestId('mock-session-copilot')).toBeNull();

    // Disabling settings.features.sidebar automatically closes the board.
    act(() => {
      const current = useDbStore.getState().db;
      useDbStore.setState({
        db: {
          ...current,
          settings: {
            ...current.settings,
            features: { ...current.settings.features, sidebar: false },
          },
        },
      });
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('layers Escape across SessionMoveMenu, SessionCopilot, and SessionBoard and restores focus to copilot toggle', () => {
    const onClose = vi.fn();
    render(<SessionBoard onClose={onClose} />);

    const copilotButton = screen.getByRole('button', { name: t('board.copilot') });

    // Open Copilot, focus inside it, and close via Copilot header close button -> restores focus to toggle.
    fireEvent.click(copilotButton);
    const mockCloseButton = screen.getByRole('button', { name: 'Close mock copilot' });
    mockCloseButton.focus();
    expect(document.activeElement).toBe(mockCloseButton);

    fireEvent.click(mockCloseButton);
    expect(screen.queryByTestId('mock-session-copilot')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(copilotButton);

    // Re-open Copilot and also open SessionMoveMenu.
    fireEvent.click(copilotButton);
    expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();

    const workCard = screen.getByRole('link', { name: 'Work roadmap' }).closest('article')!;
    const moveTrigger = workCard.querySelector<HTMLButtonElement>('.ax-board-card__folder')!;
    fireEvent.click(moveTrigger);
    expect(screen.getByRole('menu', { name: t('sidebar.moveTo') })).toBeInTheDocument();

    // First Escape closes only SessionMoveMenu and restores focus to the move trigger.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(moveTrigger);

    // Second Escape closes only SessionCopilot and restores focus to .ax-board__copilot-toggle.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('mock-session-copilot')).toBeNull();
    expect(copilotButton).toHaveAttribute('aria-pressed', 'false');
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(copilotButton);

    // Third Escape closes SessionBoard.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('restores focus to board launcher when closing board via backdrop or header close while Copilot is open', () => {
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.textContent = 'Open board';
    document.body.appendChild(launcher);

    try {
      // Backdrop click while Copilot is open closes the whole board and restores launcher focus.
      launcher.focus();
      expect(document.activeElement).toBe(launcher);
      const first = render(<SessionBoard onClose={() => first.unmount()} />);
      fireEvent.click(screen.getByRole('button', { name: t('board.copilot') }));
      expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();

      fireEvent.mouseDown(document.querySelector<HTMLElement>('.ax-backdrop')!);
      expect(document.activeElement).toBe(launcher);

      // Board header close button while Copilot is open closes the whole board and restores launcher focus.
      launcher.focus();
      const second = render(<SessionBoard onClose={() => second.unmount()} />);
      fireEvent.click(screen.getByRole('button', { name: t('board.copilot') }));
      expect(screen.getByTestId('mock-session-copilot')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: t('common.close') }));
      expect(document.activeElement).toBe(launcher);
    } finally {
      launcher.remove();
    }
  });
});

describe('SessionBoard drag-and-drop', () => {
  it('drags single and multi-selected cards onto folder and unfiled targets and handles malformed or missing drag payloads', async () => {
    render(<SessionBoard onClose={vi.fn()} />);

    const rail = document.querySelector<HTMLElement>('.ax-board__rail')!;
    const personalTarget = within(rail).getByRole('button', { name: /Personal/ });
    const unfiledTarget = within(rail).getByRole('button', {
      name: new RegExp(t('sidebar.unfiled')),
    });
    const workCard = screen.getByRole('link', { name: 'Work roadmap' }).closest('article')!;

    // Single card dragStart -> dragOver -> dragLeave -> drop on Personal folder.
    const singleDt = createDataTransfer();
    fireEvent.dragStart(workCard, { dataTransfer: singleDt });
    expect(workCard).toHaveAttribute('data-dragging', 'true');
    expect(singleDt.getData('text/plain')).toBe('c-work');
    expect(JSON.parse(singleDt.getData(DRAG_MIME))).toEqual(['c-work']);

    fireEvent.dragOver(personalTarget, { dataTransfer: singleDt });
    expect(personalTarget).toHaveAttribute('data-drop-active', 'true');

    // dragLeave to a child node keeps drop-active true.
    const childLabel = personalTarget.querySelector('.ax-board-rail__name')!;
    fireEvent(
      personalTarget,
      new MouseEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: childLabel }),
    );
    expect(personalTarget).toHaveAttribute('data-drop-active', 'true');

    // dragLeave outside clears drop-active.
    fireEvent(
      personalTarget,
      new MouseEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: rail }),
    );
    expect(personalTarget).toHaveAttribute('data-drop-active', 'false');

    fireEvent.dragOver(personalTarget, { dataTransfer: singleDt });
    await act(async () => {
      fireEvent.drop(personalTarget, { dataTransfer: singleDt });
      await Promise.resolve();
    });

    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-work',
      folderId: 'f-personal',
    });
    expect(workCard).toHaveAttribute('data-dragging', 'false');
    expect(personalTarget).toHaveAttribute('data-drop-active', 'false');

    // Multi-select drag payload moves all selected conversations onto Unfiled (folderId: null).
    mocks.dispatchAndCommit.mockClear();
    fireEvent.click(screen.getByLabelText('Work roadmap'));
    fireEvent.click(screen.getByLabelText('Nested project spec'));

    const multiDt = createDataTransfer();
    fireEvent.dragStart(workCard, { dataTransfer: multiDt });
    expect(JSON.parse(multiDt.getData(DRAG_MIME))).toEqual(['c-work', 'c-nested']);

    await act(async () => {
      fireEvent.drop(unfiledTarget, { dataTransfer: multiDt });
      await Promise.resolve();
    });

    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(2);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-work',
      folderId: null,
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-nested',
      folderId: null,
    });

    // Malformed JSON in DRAG_MIME falls back to text/plain.
    mocks.dispatchAndCommit.mockClear();
    const malformedDt = createDataTransfer({
      [DRAG_MIME]: '{not-valid-json',
      'text/plain': 'c-unfiled',
    });
    await act(async () => {
      fireEvent.drop(personalTarget, { dataTransfer: malformedDt });
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-unfiled',
      folderId: 'f-personal',
    });

    // Missing DRAG_MIME is ignored on dragOver and drop.
    mocks.dispatchAndCommit.mockClear();
    const foreignDt = createDataTransfer({ 'text/plain': 'c-unfiled' });
    fireEvent.dragOver(personalTarget, { dataTransfer: foreignDt });
    expect(personalTarget).toHaveAttribute('data-drop-active', 'false');
    await act(async () => {
      fireEvent.drop(personalTarget, { dataTransfer: foreignDt });
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // dragEnd clears dragging state.
    const endDt = createDataTransfer();
    fireEvent.dragStart(workCard, { dataTransfer: endDt });
    expect(workCard).toHaveAttribute('data-dragging', 'true');
    fireEvent.dragEnd(workCard);
    expect(workCard).toHaveAttribute('data-dragging', 'false');
  });
});

describe('SessionBoard selection mode and bulk moves', () => {
  it('toggles selection mode, resets on scope/filter changes, prunes removed items, and handles bulkMove success and partial failure', async () => {
    const { rerender } = render(<SessionBoard onClose={vi.fn()} />);

    const rail = document.querySelector<HTMLElement>('.ax-board__rail')!;
    const selectToggle = screen.getByRole('button', { name: t('sidebar.select') });
    fireEvent.click(selectToggle);
    expect(screen.getByRole('button', { name: t('sidebar.cancelSelect') })).toBeInTheDocument();

    // Clicking a card in selection mode toggles selection instead of opening.
    const workCard = screen.getByRole('link', { name: 'Work roadmap' }).closest('article')!;
    fireEvent.click(workCard);
    expect(screen.getByText(t('sidebar.selectedCount', { count: 1 }))).toBeInTheDocument();

    // Scope change resets selection mode and selectedIds.
    fireEvent.click(rail.querySelector<HTMLButtonElement>('button[title="Work"]')!);
    expect(document.querySelector('.ax-board-bulk')).toBeNull();

    // Switch back to all, select two items, then prune one when list updates.
    fireEvent.click(within(rail).getByRole('button', { name: new RegExp(t('sidebar.allChats')) }));
    fireEvent.click(screen.getByLabelText('Work roadmap'));
    fireEvent.click(screen.getByLabelText('Unfiled scratchpad'));
    expect(screen.getByText(t('sidebar.selectedCount', { count: 2 }))).toBeInTheDocument();

    mocks.indexQuery.data = {
      pages: [
        makePage([
          makeConversation('c-work', 'Work roadmap', dayAt(0)),
          makeConversation('c-nested', 'Nested project spec', dayAt(1)),
        ]),
      ],
    };
    rerender(<SessionBoard onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(t('sidebar.selectedCount', { count: 1 }))).toBeInTheDocument();
    });

    // Select second remaining item and bulk move to Personal (all succeed).
    fireEvent.click(screen.getByLabelText('Nested project spec'));
    const bulkBar = document.querySelector<HTMLElement>('.ax-board-bulk')!;
    const bulkSelect = within(bulkBar).getByLabelText(t('sidebar.moveTo'));
    const bulkButton = within(bulkBar).getByRole('button', { name: t('sidebar.bulkMove') });

    expect(bulkButton).toBeDisabled();
    fireEvent.change(bulkSelect, { target: { value: 'f-personal' } });
    expect(bulkButton).toBeEnabled();

    await act(async () => {
      fireEvent.click(bulkButton);
      await Promise.resolve();
    });

    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(2);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-work',
      folderId: 'f-personal',
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-nested',
      folderId: 'f-personal',
    });
    const successNotice = document.querySelector<HTMLElement>('.ax-board__notice')!;
    expect(successNotice).toHaveTextContent(t('board.moved', { count: 2 }));
    expect(successNotice).toHaveAttribute('data-error', 'false');
    expect(document.querySelector('.ax-board-bulk')).toBeNull();

    // Partial failure via Promise.allSettled shows error notice.
    mocks.dispatchAndCommit.mockReset();
    mocks.dispatchAndCommit
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('Storage failed'));

    fireEvent.click(screen.getByLabelText('Work roadmap'));
    fireEvent.click(screen.getByLabelText('Nested project spec'));

    const nextBulkBar = document.querySelector<HTMLElement>('.ax-board-bulk')!;
    fireEvent.change(within(nextBulkBar).getByLabelText(t('sidebar.moveTo')), {
      target: { value: 'unfiled' },
    });

    await act(async () => {
      fireEvent.click(within(nextBulkBar).getByRole('button', { name: t('sidebar.bulkMove') }));
      await Promise.resolve();
    });

    const errorNotice = document.querySelector<HTMLElement>('.ax-board__notice')!;
    expect(errorNotice).toHaveTextContent(t('board.moveFailed'));
    expect(errorNotice).toHaveAttribute('data-error', 'true');
  });
});

describe('SessionBoard move menu, Escape precedence, backdrop, and navigation', () => {
  it('opens SessionMoveMenu from card trigger, restores trigger focus on first Escape, and closes board on second Escape', async () => {
    const onClose = vi.fn();
    render(<SessionBoard onClose={onClose} />);

    // Initial dialog focus goes to the search input.
    expect(document.activeElement).toBe(screen.getByLabelText(t('board.search')));

    const workCard = screen.getByRole('link', { name: 'Work roadmap' }).closest('article')!;
    const trigger = workCard.querySelector<HTMLButtonElement>('.ax-board-card__folder')!;

    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: t('sidebar.moveTo') });
    expect(menu).toBeInTheDocument();
    expect(document.activeElement).toBe(within(menu).getByLabelText(t('board.folderFilter')));

    // First Escape closes only SessionMoveMenu and restores focus to the trigger.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    // Re-open and choose the already-assigned folder ('f-work'): closes menu without dispatching.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Work' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Re-open via icon button and choose a different folder ('f-personal'): dispatches move.
    const moveIconButton = workCard.querySelector<HTMLButtonElement>('.ax-board-card__move')!;
    fireEvent.click(moveIconButton);
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Personal' }));
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c-work',
      folderId: 'f-personal',
    });

    // Second Escape (with no move menu open) calls onClose.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop mousedown and navigates when opening a non-current conversation', () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, assign: assignMock },
      writable: true,
      configurable: true,
    });

    const onClose = vi.fn();
    render(<SessionBoard onClose={onClose} />);

    // Clicking the current conversation ('c-work') closes board without navigating.
    fireEvent.click(screen.getByRole('link', { name: 'Work roadmap' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(assignMock).not.toHaveBeenCalled();

    // Clicking a different conversation ('c-personal') closes board and navigates via location.assign.
    fireEvent.click(screen.getByRole('link', { name: 'Weekend recipes' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(assignMock).toHaveBeenCalledTimes(1);
    expect(assignMock.mock.calls[0]?.[0]).toContain('c-personal');

    // Backdrop mouseDown directly on .ax-backdrop calls onClose.
    const backdrop = document.querySelector<HTMLElement>('.ax-backdrop')!;
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
