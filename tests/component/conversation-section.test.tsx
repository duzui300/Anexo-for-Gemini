import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  ConversationSection,
  MATCH_SOURCE_KEYS,
  TIME_KEYS,
} from '@/app/sidebar/ConversationSection';
import type { Folder } from '@/data/schema';
import type { ConversationMatchSource } from '@/domain/conversation-search';
import type { ExportOpenConversationResult } from '@/features/export/open-chat-export';
import { GeminiApiError, type ConversationPageStatus } from '@/gemini/conversations';
import { t } from '@/i18n';
import type { ConversationSummary } from '@/types/conversation';
import { dispatchTrustedKeyDown } from './helpers';

const NOW = new Date(2026, 9, 24, 15, 30).getTime();

function daysAgo(days: number): number {
  const date = new Date(NOW);
  date.setDate(date.getDate() - days);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

const mocks = vi.hoisted(() => ({
  currentConversationId: 'c1' as string | null,
  observedPageStatus: null as ConversationPageStatus | null,
  dispatchAndCommit: vi.fn(async () => undefined),
  exportOpenConversation: vi.fn(async (): Promise<ExportOpenConversationResult> => ({
    ok: true,
    format: 'md',
  })),
  rememberFolderForNewChat: vi.fn(async (): Promise<void> => {}),
  clearPendingFolderForNewChat: vi.fn(async (): Promise<void> => {}),
  locationAssign: vi.fn(),
  observerCallback: null as ((entries: IntersectionObserverEntry[]) => void) | null,
  observerDisconnect: vi.fn(),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.currentConversationId,
}));

vi.mock('@/gemini/selectors', () => ({
  getConversationId: () => mocks.currentConversationId,
}));

vi.mock('@/features/export/open-chat-export', () => ({
  exportOpenConversation: mocks.exportOpenConversation,
}));

vi.mock('@/features/conversations/hooks', () => ({
  isPaginationPausedStatus: (status: ConversationPageStatus | null | undefined) =>
    status === 'timeout' || status === 'offline',
  useConversationIndexPageStatus: () => mocks.observedPageStatus,
}));

vi.mock('@/app/sidebar/pending-folder', () => ({
  rememberFolderForNewChat: mocks.rememberFolderForNewChat,
  clearPendingFolderForNewChat: mocks.clearPendingFolderForNewChat,
}));

class MockIntersectionObserver {
  constructor(callback: (entries: IntersectionObserverEntry[]) => void) {
    mocks.observerCallback = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {
    mocks.observerDisconnect();
  }
}

function makeRect(patch: Partial<DOMRect>): DOMRect {
  return {
    x: patch.left ?? 0,
    y: patch.top ?? 0,
    top: patch.top ?? 0,
    right: patch.right ?? 0,
    bottom: patch.bottom ?? 0,
    left: patch.left ?? 0,
    width: patch.width ?? 0,
    height: patch.height ?? 0,
    toJSON: () => ({}),
  };
}

function makeChat(id: string, title: string, updateTime: number): ConversationSummary {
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

const FOLDERS: Record<string, Folder> = {
  f1: {
    id: 'f1',
    name: 'Work',
    color: '#1a73e8',
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
  },
  f2: {
    id: 'f2',
    name: 'Personal',
    color: '#188038',
    parentId: null,
    order: 200,
    createdAt: 2,
    updatedAt: 2,
  },
};

function baseProps(overrides: Partial<React.ComponentProps<typeof ConversationSection>> = {}) {
  return {
    items: [makeChat('c1', 'Today Chat', daysAgo(0)), makeChat('c2', 'Yesterday Chat', daysAgo(1))],
    total: 2,
    loading: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    searchQuery: '',
    selected: 'all',
    knownConversationIds: ['c1', 'c2'],
    folders: FOLDERS,
    assignments: { c1: 'f1' },
    bulkEnabled: true,
    exportEnabled: true,
    ...overrides,
  };
}

const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;
const originalClipboard = navigator.clipboard;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mocks.currentConversationId = 'c1';
  mocks.observedPageStatus = null;
  mocks.observerCallback = null;
  mocks.observerDisconnect.mockClear();
  mocks.dispatchAndCommit.mockClear();
  mocks.exportOpenConversation.mockReset();
  mocks.exportOpenConversation.mockResolvedValue({ ok: true, format: 'md' });
  mocks.rememberFolderForNewChat.mockReset();
  mocks.rememberFolderForNewChat.mockResolvedValue(undefined);
  mocks.clearPendingFolderForNewChat.mockReset();
  mocks.clearPendingFolderForNewChat.mockResolvedValue(undefined);
  mocks.locationAssign.mockClear();

  vi.stubGlobal('location', {
    ...window.location,
    assign: mocks.locationAssign,
  });
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true });
  Object.defineProperty(navigator, 'clipboard', {
    value: originalClipboard,
    configurable: true,
  });
});

describe('ConversationSection', () => {
  it('renders loading skeletons, GeminiApiError 401/429/generic errors with Retry, empty states, and TIME_KEYS buckets', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ConversationSection {...baseProps({ items: [], loading: true, onRetry })} />,
    );
    expect(screen.getByLabelText(t('sidebar.loading'))).toBeInTheDocument();

    // 401 error
    rerender(
      <ConversationSection
        {...baseProps({ items: [], error: new GeminiApiError(401, 'auth'), onRetry })}
      />,
    );
    expect(screen.getByText(t('sidebar.signIn'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // 429 error
    rerender(
      <ConversationSection
        {...baseProps({ items: [], error: new GeminiApiError(429, 'rate'), onRetry })}
      />,
    );
    expect(screen.getByText(t('sidebar.rateLimited'))).toBeInTheDocument();

    // Generic error
    rerender(
      <ConversationSection {...baseProps({ items: [], error: new Error('boom'), onRetry })} />,
    );
    expect(screen.getByText(t('sidebar.loadFailed'))).toBeInTheDocument();

    // Empty states: all, folder, and searchQuery
    rerender(<ConversationSection {...baseProps({ items: [], selected: 'all' })} />);
    expect(screen.getByText(t('sidebar.noConversations'))).toBeInTheDocument();

    rerender(<ConversationSection {...baseProps({ items: [], selected: 'f1' })} />);
    expect(screen.getByText(t('sidebar.noFolderConversations'))).toBeInTheDocument();

    rerender(<ConversationSection {...baseProps({ items: [], searchQuery: 'missing' })} />);
    expect(screen.getByText(t('sidebar.noResults'))).toBeInTheDocument();

    // All TIME_KEYS bucket headers + match source hints + inline retry when error && items.length > 0
    const matchSources = new Map<string, ConversationMatchSource>([['c-old', 'bookmark']]);
    rerender(
      <ConversationSection
        {...baseProps({
          items: [
            makeChat('c-today', 'Today Chat', daysAgo(0)),
            makeChat('c-yest', 'Yesterday Chat', daysAgo(1)),
            makeChat('c-week', 'Last Week Chat', daysAgo(4)),
            makeChat('c-month', 'Last Month Chat', daysAgo(15)),
            makeChat('c-old', 'Ancient Chat', daysAgo(60)),
          ],
          matchSources,
          error: new Error('partial failure'),
          onRetry,
        })}
      />,
    );

    expect(screen.getByText(t(TIME_KEYS.today))).toBeInTheDocument();
    expect(screen.getByText(t(TIME_KEYS.yesterday))).toBeInTheDocument();
    expect(screen.getByText(t(TIME_KEYS.previousWeek))).toBeInTheDocument();
    expect(screen.getByText(t(TIME_KEYS.previousMonth))).toBeInTheDocument();
    expect(screen.getByText(t(TIME_KEYS.older))).toBeInTheDocument();
    expect(screen.getByText(t(MATCH_SOURCE_KEYS.bookmark))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('triggers pagination from IntersectionObserver, scroll fallback, and manual Retry when paused', () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <ConversationSection {...baseProps({ hasNextPage: true, onLoadMore })} />,
    );

    // IntersectionObserver triggers onLoadMore
    act(() => {
      mocks.observerCallback?.([{ isIntersecting: false } as IntersectionObserverEntry]);
    });
    expect(onLoadMore).not.toHaveBeenCalled();

    act(() => {
      mocks.observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Scroll fallback on .ax-conv-section near bottom triggers onLoadMore
    const scroller = document.querySelector('.ax-conv-section') as HTMLElement;
    Object.defineProperty(scroller, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 240, configurable: true });
    fireEvent.scroll(scroller);
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // When pagination is paused (timeout), shows manual Retry button instead of auto-loading
    rerender(
      <ConversationSection
        {...baseProps({ hasNextPage: true, pageStatus: 'timeout', onLoadMore })}
      />,
    );
    const retryMoreBtn = screen.getByRole('button', { name: t('sidebar.retry') });
    fireEvent.click(retryMoreBtn);
    expect(onLoadMore).toHaveBeenCalledTimes(3);
  });

  it('manages multi-select mode, prunes hidden IDs, resets deleted bulkMoveTarget, and dispatches bulk moves', async () => {
    const props = baseProps();
    const { rerender } = render(<ConversationSection {...props} />);

    // Enter select mode
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.select') }));
    const moveBtn = screen.getByRole('button', { name: t('sidebar.bulkMove') });
    expect(moveBtn).toBeDisabled();

    // Select both chats
    fireEvent.click(screen.getByLabelText('Today Chat'));
    fireEvent.click(screen.getByLabelText('Yesterday Chat'));
    expect(moveBtn).toBeEnabled();

    // Choose folder f2 as target, then remove f2 from folders -> resets target to 'unfiled'
    const select = screen.getByLabelText(t('sidebar.moveTo')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'f2' } });
    expect(select.value).toBe('f2');

    // Prune c2 from items and delete f2 from folders
    rerender(
      <ConversationSection
        {...props}
        items={[makeChat('c1', 'Today Chat', daysAgo(0))]}
        folders={{ f1: FOLDERS.f1! }}
      />,
    );
    expect(select.value).toBe('unfiled');
    expect(screen.getByText(t('sidebar.selectedCount', { count: '1' }))).toBeInTheDocument();

    // Select f1 and bulk move -> dispatches conversation/move only for remaining visible selected id (c1)
    fireEvent.change(select, { target: { value: 'f1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('sidebar.bulkMove') }));
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c1',
      folderId: 'f1',
    });

    // Changing selected filter resets multi-select mode
    rerender(<ConversationSection {...props} selected="unfiled" />);
    expect(screen.queryByRole('button', { name: t('sidebar.bulkMove') })).not.toBeInTheDocument();
  });

  it('portals row menu into ShadowRoot .ax-root, flips above near bottom, moves, copies link, exports md/html/pdf, and handles new-chat pending folder', async () => {
    const shadowHost = document.createElement('div');
    document.body.appendChild(shadowHost);
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    const axRoot = document.createElement('div');
    axRoot.className = 'ax-root';
    const mount = document.createElement('div');
    axRoot.appendChild(mount);
    shadow.appendChild(axRoot);

    const { rerender } = render(<ConversationSection {...baseProps({ selected: 'f1' })} />, {
      container: mount,
    });

    // New chat link in a folder records pending folder and awaits persistence before navigating
    let resolvePersist!: () => void;
    mocks.rememberFolderForNewChat.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePersist = resolve;
        }),
    );
    const newChatLink = axRoot.querySelector(
      `a[aria-label="${t('sidebar.newChat')}"]`,
    ) as HTMLAnchorElement;
    fireEvent.click(newChatLink);
    expect(mocks.rememberFolderForNewChat).toHaveBeenCalledWith('f1', ['c1', 'c2'], 'c1');
    expect(mocks.locationAssign).not.toHaveBeenCalled();
    await act(async () => {
      resolvePersist();
    });
    expect(mocks.locationAssign).toHaveBeenCalledTimes(1);

    // New chat link in 'all' clears pending folder before navigating
    rerender(<ConversationSection {...baseProps({ selected: 'all' })} />);
    await act(async () => {
      fireEvent.click(newChatLink);
    });
    expect(mocks.clearPendingFolderForNewChat).toHaveBeenCalledTimes(1);
    expect(mocks.locationAssign).toHaveBeenCalledTimes(2);

    // Open menu on c1 near bottom of viewport -> portals to .ax-root and flips above
    const menuButtons = axRoot.querySelectorAll<HTMLButtonElement>('.ax-conv-row__menu-btn');
    const c1MenuBtn = menuButtons[0]!;
    c1MenuBtn.getBoundingClientRect = () =>
      makeRect({ top: 700, bottom: 730, left: 260, right: 290, width: 30, height: 30 });

    fireEvent.click(c1MenuBtn);
    const menu = axRoot.querySelector('.ax-conv-menu') as HTMLElement;
    expect(menu).toBeInTheDocument();
    expect(menu.parentElement).toBe(axRoot);
    expect(menu).toHaveAttribute('data-placement', 'above');

    // Copy link writes URL and shows copied label, then resets after 1500ms
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: t('sidebar.copyLink') }));
      await Promise.resolve();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('/app/c1'));
    expect(within(menu).getByRole('menuitem', { name: t('sidebar.copied') })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(within(menu).getByRole('menuitem', { name: t('sidebar.copyLink') })).toBeInTheDocument();

    // Move to Personal folder dispatches conversation/move and closes menu
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: /Personal/ }));
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c1',
      folderId: 'f2',
    });
    expect(axRoot.querySelector('.ax-conv-menu')).not.toBeInTheDocument();

    // Export Markdown, HTML, and PDF for active chat c1 (and error notice on failure)
    fireEvent.click(c1MenuBtn);
    await act(async () => {
      fireEvent.click(
        within(axRoot.querySelector('.ax-conv-menu') as HTMLElement).getByRole('menuitem', {
          name: t('sidebar.exportMarkdown'),
        }),
      );
      await Promise.resolve();
    });
    expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
      conversationId: 'c1',
      format: 'md',
    });

    mocks.exportOpenConversation.mockResolvedValueOnce({
      ok: false,
      reason: 'load_failed',
      message: 'Export unavailable',
    });
    fireEvent.click(c1MenuBtn);
    await act(async () => {
      fireEvent.click(
        within(axRoot.querySelector('.ax-conv-menu') as HTMLElement).getByRole('menuitem', {
          name: t('sidebar.exportHtml'),
        }),
      );
      await Promise.resolve();
    });
    expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
      conversationId: 'c1',
      format: 'html',
    });
    expect(within(axRoot).getByText('Export unavailable')).toBeInTheDocument();

    // Notice clears after 3000ms
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(within(axRoot).queryByText('Export unavailable')).not.toBeInTheDocument();

    // Export PDF
    fireEvent.click(c1MenuBtn);
    await act(async () => {
      fireEvent.click(
        within(axRoot.querySelector('.ax-conv-menu') as HTMLElement).getByRole('menuitem', {
          name: t('sidebar.exportPdf'),
        }),
      );
      await Promise.resolve();
    });
    expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
      conversationId: 'c1',
      format: 'pdf',
    });

    // Non-active conversation c2 does not show export buttons, and Escape closes the menu
    const c2MenuBtn = menuButtons[1]!;
    fireEvent.click(c2MenuBtn);
    const c2Menu = axRoot.querySelector('.ax-conv-menu') as HTMLElement;
    expect(
      within(c2Menu).queryByRole('menuitem', { name: t('sidebar.exportMarkdown') }),
    ).not.toBeInTheDocument();
    dispatchTrustedKeyDown(c2Menu, { key: 'Escape' });
    expect(axRoot.querySelector('.ax-conv-menu')).not.toBeInTheDocument();
  });
});
