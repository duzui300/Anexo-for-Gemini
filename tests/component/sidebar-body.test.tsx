import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SidebarBody } from '@/app/sidebar/SidebarBody';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import { FOLDER_COLORS } from '@/domain/folder-colors';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import type { ConversationSummary } from '@/types/conversation';

const NOW = new Date(2026, 9, 24, 15, 30).getTime();

interface MockQueryState {
  data:
    | {
        pages: Array<{ items: ConversationSummary[]; total: number | null; cursor: string | null }>;
      }
    | undefined;
  isPending: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: ReturnType<typeof vi.fn>;
  refetch: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  indexState: null as unknown as MockQueryState,
  searchState: null as unknown as MockQueryState,
  lastSearchQuery: '' as string,
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const current = useDbStore.getState().db;
    useDbStore.setState({ db: applyCommand(current, command) });
  }),
  updateSettings: vi.fn(async (patch: { ui?: { collapsedFolderIds?: string[] } }) => {
    const current = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...current,
        settings: {
          ...current.settings,
          ui: { ...current.settings.ui, ...(patch.ui ?? {}) },
        },
      },
    });
  }),
  observerCallback: null as ((entries: IntersectionObserverEntry[]) => void) | null,
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => null,
  useCurrentAccountKey: () => 'u/0',
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: (data: { pages: Array<{ items: ConversationSummary[] }> } | undefined) => {
    if (!data) return [];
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
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => 'ok',
  useConversationIndexPageStatus: () => 'ok',
  useConversationIndex: () => mocks.indexState,
  useConversationSearch: (query: string) => {
    mocks.lastSearchQuery = query;
    return mocks.searchState;
  },
}));

function makeConversation(
  id: string,
  title: string,
  updateTime: number = NOW,
): ConversationSummary {
  return {
    id,
    title,
    createTime: updateTime - 1000,
    updateTime,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    account: 'u/0',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function seedDb() {
  const db = createDefaultDb(NOW);
  db.folders = {
    parent: {
      id: 'parent',
      name: 'Engineering',
      color: '#188038',
      parentId: null,
      order: 100,
      createdAt: 1,
      updatedAt: 1,
    },
    child: {
      id: 'child',
      name: 'Frontend',
      color: '#9334e6',
      parentId: 'parent',
      order: 100,
      createdAt: 2,
      updatedAt: 2,
    },
    custom: {
      id: 'custom',
      name: 'Legacy',
      color: '#123456',
      parentId: null,
      order: 200,
      createdAt: 3,
      updatedAt: 3,
    },
  };
  db.conversationFolders = {
    c1: 'parent',
    c2: 'child',
  };
  db.notes.n1 = {
    id: 'n1',
    conversationId: 'c3',
    messageId: 'm1',
    messageIndex: 0,
    role: 'assistant',
    anchorText: 'Quantum rollout checklist',
    text: 'Needs review',
    conversationTitle: 'Unfiled Chat',
    createdAt: NOW,
    updatedAt: NOW,
    orphaned: false,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
}

class MockIntersectionObserver {
  constructor(callback: (entries: IntersectionObserverEntry[]) => void) {
    mocks.observerCallback = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mocks.observerCallback = null;
  mocks.lastSearchQuery = '';
  mocks.dispatchAndCommit.mockClear();
  mocks.updateSettings.mockClear();

  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

  const items = [
    makeConversation('c1', 'Backend RFC'),
    makeConversation('c2', 'React Hooks Guide'),
    makeConversation('c3', 'Unfiled Chat'),
  ];
  mocks.indexState = {
    data: { pages: [{ items, total: 3, cursor: null }] },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  };
  mocks.searchState = {
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  };

  seedDb();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SidebarBody', () => {
  it('debounces search by 220ms, merges server and local matches, and clears via clear button', () => {
    mocks.searchState.data = {
      pages: [
        {
          items: [makeConversation('c-server', 'Quantum Server Hit')],
          total: 1,
          cursor: null,
        },
      ],
    };

    render(<SidebarBody open />);
    const input = screen.getByLabelText(t('sidebar.search'));

    fireEvent.change(input, { target: { value: '  quantum  ' } });
    // Before 220ms debounce elapses, query is still empty.
    expect(mocks.lastSearchQuery).toBe('');

    act(() => {
      vi.advanceTimersByTime(219);
    });
    expect(mocks.lastSearchQuery).toBe('');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mocks.lastSearchQuery).toBe('quantum');

    // Merges server hit (title match) and local note match (c3)
    expect(screen.getByRole('link', { name: /Quantum Server Hit/ })).toBeInTheDocument();
    const noteLink = screen.getByRole('link', { name: /Unfiled Chat/ });
    expect(within(noteLink).getByText(t('search.matchNote'))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Backend RFC/ })).not.toBeInTheDocument();

    // Clear button resets search input, restores focus to the input, and restores all items after debounce
    const clearBtn = document.querySelector('.ax-sidebar__search-clear') as HTMLButtonElement;
    expect(clearBtn).toBeInTheDocument();
    clearBtn.focus();
    fireEvent.click(clearBtn);
    expect(document.activeElement).toBe(input);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(mocks.lastSearchQuery).toBe('');
    expect(screen.getByRole('link', { name: /Backend RFC/ })).toBeInTheDocument();
  });

  it('filters by folder descendants, supports unfiled and organizerRequest, and resets to all if selected folder disappears', () => {
    render(<SidebarBody open />);

    // Select parent folder -> includes c1 (parent) and c2 (child descendant), excludes c3 (unfiled)
    fireEvent.click(screen.getByRole('treeitem', { name: /Engineering/ }));
    expect(screen.getByRole('link', { name: /Backend RFC/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /React Hooks Guide/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Unfiled Chat/ })).not.toBeInTheDocument();

    // Select unfiled -> shows only c3
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('sidebar.unfiled')) }));
    expect(screen.getByRole('link', { name: /Unfiled Chat/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Backend RFC/ })).not.toBeInTheDocument();

    // organizerRequest selects child folder
    act(() => {
      useUiStore.getState().requestOrganizer('child');
    });
    expect(screen.getByRole('link', { name: /React Hooks Guide/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Backend RFC/ })).not.toBeInTheDocument();

    // Removing the selected folder resets selection back to 'all'
    act(() => {
      const db = useDbStore.getState().db;
      const nextFolders = { ...db.folders };
      delete nextFolders.child;
      useDbStore.setState({ db: { ...db, folders: nextFolders } });
    });
    expect(screen.getByRole('link', { name: /Backend RFC/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Unfiled Chat/ })).toBeInTheDocument();
  });

  it('creates root and subfolder with color inheritance, Escape cancel, duplicate submit guard, and collapsed parent expansion', async () => {
    // Collapse 'parent' initially so creating a subfolder inside it expands it.
    const currentDb = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...currentDb,
        settings: {
          ...currentDb.settings,
          ui: { ...currentDb.settings.ui, collapsedFolderIds: ['parent'] },
        },
      },
    });

    render(<SidebarBody open />);

    // 1) Open root folder form, pick a swatch, cancel on Escape -> restores focus to opener
    const newFolderBtn = screen.getByRole('button', { name: t('sidebar.newFolder') });
    newFolderBtn.focus();
    fireEvent.click(newFolderBtn);

    const nameInput = screen.getByLabelText(t('sidebar.folderName'));
    expect(screen.getByText(t('sidebar.rootFolder'))).toBeInTheDocument();
    const redSwatch = screen.getByRole('button', { name: t('sidebar.colorRed') });
    fireEvent.click(redSwatch);
    expect(redSwatch).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(screen.queryByLabelText(t('sidebar.folderName'))).not.toBeInTheDocument();
    expect(document.activeElement).toBe(newFolderBtn);

    // 2) Open subfolder form for 'custom' (invalid color '#123456') -> falls back to FOLDER_COLORS[0]
    fireEvent.click(
      screen.getByRole('button', { name: t('sidebar.folderActions', { name: 'Legacy' }) }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.addSubfolder') }));
    expect(screen.getByText(t('sidebar.subfolderIn', { name: 'Legacy' }))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('sidebar.colorBlue') })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: t('common.cancel') }));

    // 3) Open subfolder form for 'parent' (valid green color '#188038') -> inherits green
    fireEvent.click(
      screen.getByRole('button', { name: t('sidebar.folderActions', { name: 'Engineering' }) }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.addSubfolder') }));
    expect(screen.getByRole('button', { name: t('sidebar.colorGreen') })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const pendingCreate = deferred<void>();
    mocks.dispatchAndCommit.mockImplementationOnce(async (command: DbCommand) => {
      await pendingCreate.promise;
      const db = useDbStore.getState().db;
      useDbStore.setState({ db: applyCommand(db, command) });
    });

    const subInput = screen.getByLabelText(t('sidebar.folderName'));
    fireEvent.change(subInput, { target: { value: '  Platform  ' } });

    const form = subInput.closest('form') as HTMLFormElement;
    // Submit twice while first create is still pending -> duplicate submit is ignored
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingCreate.resolve();
      await Promise.resolve();
    });

    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/create',
        folder: expect.objectContaining({
          name: 'Platform',
          parentId: 'parent',
          color: FOLDER_COLORS[3],
        }),
      }),
    );
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { collapsedFolderIds: [] } });
    // Newly created folder is selected and rendered in the tree
    const createdItem = screen.getByRole('treeitem', { name: /Platform/ });
    expect(createdItem).toHaveAttribute('aria-selected', 'true');
  });

  it('queues one follow-up loadMore fetch, drops stale queued fetches on query change or unmount, and retries active query', async () => {
    const firstFetch = deferred<object>();
    const secondFetch = deferred<object>();
    mocks.indexState.hasNextPage = true;
    mocks.indexState.fetchNextPage = vi
      .fn()
      .mockReturnValueOnce(firstFetch.promise)
      .mockReturnValueOnce(secondFetch.promise);

    const { unmount } = render(<SidebarBody open />);

    // Trigger loadMore 3 times while first fetch is in flight -> only 1 follow-up should queue
    act(() => {
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    });
    expect(mocks.indexState.fetchNextPage).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstFetch.resolve({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.indexState.fetchNextPage).toHaveBeenCalledTimes(2);

    // While second fetch is in flight, queue another loadMore, then change query -> stale queued fetch is dropped
    act(() => {
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    });

    mocks.searchState.hasNextPage = true;
    mocks.searchState.error = new Error('search failed');
    mocks.searchState.data = { pages: [{ items: [], total: 0, cursor: null }] };

    fireEvent.change(screen.getByLabelText(t('sidebar.search')), { target: { value: 'abc' } });
    act(() => {
      vi.advanceTimersByTime(220);
    });

    await act(async () => {
      secondFetch.resolve({});
      await Promise.resolve();
      await Promise.resolve();
    });
    // Dropped because queryVersionRef changed
    expect(mocks.indexState.fetchNextPage).toHaveBeenCalledTimes(2);
    expect(mocks.searchState.fetchNextPage).not.toHaveBeenCalled();

    // Retry while search query is active calls serverSearch.refetch
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(mocks.searchState.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.indexState.refetch).not.toHaveBeenCalled();

    // Clear query and test index retry + unmount drops queued fetch
    mocks.indexState.error = new Error('index failed');
    mocks.indexState.data = { pages: [{ items: [], total: 0, cursor: null }] };
    fireEvent.change(screen.getByLabelText(t('sidebar.search')), { target: { value: '' } });
    act(() => {
      vi.advanceTimersByTime(220);
    });
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(mocks.indexState.refetch).toHaveBeenCalledTimes(1);

    const unmountFetch = deferred<object>();
    mocks.indexState.fetchNextPage.mockReturnValueOnce(unmountFetch.promise);
    act(() => {
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    });
    unmount();
    await act(async () => {
      unmountFetch.resolve({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.indexState.fetchNextPage).toHaveBeenCalledTimes(3);
  });
});
