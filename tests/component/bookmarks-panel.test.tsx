import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import type { ConversationDetail } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-a' as string | null,
  detail: null as ConversationDetail | null,
  dispatchAndCommit: vi.fn(async (_command?: DbCommand) => ({})),
  updateSettings: vi.fn(async () => undefined),
  jumpToMessage: vi.fn(async () => true),
  setPendingJump: vi.fn(async () => undefined),
  cachedConversationRoute: vi.fn(async () => null as { account?: string | null } | null),
  buildConversationUrlForAccount: vi.fn((id: string, account?: string | null) =>
    account
      ? `https://gemini.google.com/u/${account}/app/${id}`
      : `https://gemini.google.com/app/${id}`,
  ),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({ data: mocks.detail }),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: mocks.jumpToMessage,
}));

vi.mock('@/app/rail/pending-jump', () => ({
  setPendingJump: mocks.setPendingJump,
}));

vi.mock('@/gemini/conversation-cache', () => ({
  cachedConversationRoute: mocks.cachedConversationRoute,
}));

vi.mock('@/gemini/navigation', () => ({
  buildConversationUrlForAccount: mocks.buildConversationUrlForAccount,
}));

import { BookmarksPanel } from '@/app/rail/BookmarksPanel';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { runLatestUndo, useToastStore } from '@/stores/toast-store';

function seedBookmarks(includeCurrent = true, includeOther = true) {
  const db = createDefaultDb(1_000);
  db.settings.features.minimap = true;
  if (includeCurrent) {
    db.bookmarks.b1 = {
      id: 'b1',
      conversationId: 'conv-a',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      preview: 'Cached response in current chat',
      conversationTitle: 'Current Chat',
      createdAt: 2_000,
    };
  }
  if (includeOther) {
    db.bookmarks.b2 = {
      id: 'b2',
      conversationId: 'conv-b',
      messageId: 'm9',
      messageIndex: 4,
      role: 'user',
      preview: 'Cross chat prompt bookmark',
      conversationTitle: null,
      createdAt: 3_000,
    };
  }
  useDbStore.setState({ db, hydrated: true, error: null });
}

let assignSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  assignSpy = vi.fn();
  vi.stubGlobal('location', {
    ...window.location,
    assign: assignSpy,
  });

  mocks.conversationId = 'conv-a';
  mocks.detail = {
    id: 'conv-a',
    title: 'Current Chat',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'm1', role: 'user', text: 'First prompt', hasCode: false, createTime: null },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Cached response in current chat',
        hasCode: false,
        createTime: null,
      },
    ],
  };
  mocks.dispatchAndCommit.mockReset();
  mocks.dispatchAndCommit.mockResolvedValue({});
  mocks.updateSettings.mockClear();
  mocks.jumpToMessage.mockClear();
  mocks.setPendingJump.mockReset();
  mocks.setPendingJump.mockResolvedValue(undefined);
  mocks.cachedConversationRoute.mockReset();
  mocks.cachedConversationRoute.mockResolvedValue(null);
  mocks.buildConversationUrlForAccount.mockClear();
  seedBookmarks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BookmarksPanel', () => {
  it('switches between current and all scopes and jumps directly for same-chat bookmarks', async () => {
    render(<BookmarksPanel />);

    expect(screen.getByText('Cached response in current chat')).toBeInTheDocument();
    expect(screen.queryByText('Cross chat prompt bookmark')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Cached response in current chat'));
    await waitFor(() => {
      expect(mocks.jumpToMessage).toHaveBeenCalledWith({
        messageId: 'm2',
        index: 1,
        total: 2,
        preview: 'Cached response in current chat',
        role: 'assistant',
      });
    });

    // Switch to All scope and verify untitled fallback for null conversationTitle
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    expect(screen.getByText('Cross chat prompt bookmark')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(t('rail.untitled')))).toBeInTheDocument();
  });

  it('stores pending jump via runtime messaging and navigates via window.location.assign for cross-chat bookmarks', async () => {
    mocks.cachedConversationRoute.mockResolvedValueOnce({ account: '2' });

    render(<BookmarksPanel />);
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    fireEvent.click(screen.getByText('Cross chat prompt bookmark'));

    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith('https://gemini.google.com/u/2/app/conv-b');
    });

    expect(mocks.setPendingJump).toHaveBeenCalledWith({
      conversationId: 'conv-b',
      messageId: 'm9',
      messageIndex: 4,
      preview: 'Cross chat prompt bookmark',
      role: 'user',
    });
  });

  it('deletes a bookmark with undo toast rollback and surfaces delete errors', async () => {
    render(<BookmarksPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
        kind: 'bookmark/remove',
        id: 'b1',
      });
      expect(useToastStore.getState().toast?.message).toBe(t('toast.bookmarkDeleted'));
      expect(useToastStore.getState().undoStack).toHaveLength(1);
    });

    // Triggering undo re-adds the removed bookmark
    await runLatestUndo();
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'bookmark/add',
      bookmark: expect.objectContaining({
        id: 'b1',
        conversationId: 'conv-a',
        preview: 'Cached response in current chat',
      }),
    });

    // Error handling when remove fails
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Delete failed'));
    fireEvent.click(screen.getByRole('button', { name: t('common.delete') }));
    await waitFor(() => {
      expect(screen.getByText('Delete failed')).toBeInTheDocument();
    });
  });

  it('renders empty-state actions for switching to all bookmarks and opening minimap', () => {
    seedBookmarks(false, true);
    render(<BookmarksPanel />);

    expect(screen.getByText(t('rail.bookmarksEmpty'))).toBeInTheDocument();

    // Open minimap action
    fireEvent.click(screen.getByRole('button', { name: t('rail.openMinimap') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'minimap', railOpen: true },
    });

    // View all bookmarks action switches to All scope
    fireEvent.click(screen.getByRole('button', { name: t('rail.viewAllBookmarks', { count: 1 }) }));
    expect(screen.getByText('Cross chat prompt bookmark')).toBeInTheDocument();
  });

  it('renders empty state when no bookmarks exist in all scope', () => {
    seedBookmarks(false, false);
    render(<BookmarksPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    expect(screen.getByText(t('rail.bookmarksAllEmpty'))).toBeInTheDocument();
  });

  it('restores focus to filter input after clearing and to neighbor row or filter input after deleting bookmarks', async () => {
    const db = createDefaultDb(1_000);
    db.bookmarks.b1 = {
      id: 'b1',
      conversationId: 'conv-a',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      preview: 'Newest bookmark',
      conversationTitle: 'Current Chat',
      createdAt: 3_000,
    };
    db.bookmarks.b2 = {
      id: 'b2',
      conversationId: 'conv-a',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      preview: 'Middle bookmark',
      conversationTitle: 'Current Chat',
      createdAt: 2_000,
    };
    db.bookmarks.b3 = {
      id: 'b3',
      conversationId: 'conv-a',
      messageId: 'm3',
      messageIndex: 2,
      role: 'user',
      preview: 'Oldest bookmark',
      conversationTitle: 'Current Chat',
      createdAt: 1_000,
    };
    useDbStore.setState({ db, hydrated: true, error: null });

    mocks.dispatchAndCommit.mockImplementation(async (command?: DbCommand) => {
      if (command) {
        const current = useDbStore.getState().db;
        useDbStore.setState({ db: applyCommand(current, command) });
      }
      return {};
    });

    render(<BookmarksPanel />);

    // Inline clear and empty-state clear both focus the filter input
    const filterInput = screen.getByRole('textbox', { name: t('rail.bookmarksFilter') });
    fireEvent.change(filterInput, { target: { value: 'Middle' } });
    const inlineClear = document.querySelector<HTMLButtonElement>('.ax-rail__search-clear')!;
    inlineClear.focus();
    fireEvent.click(inlineClear);
    expect(document.activeElement).toBe(filterInput);

    fireEvent.change(filterInput, { target: { value: 'no-match-query' } });
    const emptyClear = screen
      .getAllByRole('button', { name: t('rail.clearFilter') })
      .find((button) => !button.classList.contains('ax-rail__search-clear'))!;
    emptyClear.focus();
    fireEvent.click(emptyClear);
    expect(document.activeElement).toBe(filterInput);

    // Failed delete keeps focus on the retryable delete button
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Bookmark delete failed'));
    const firstDeleteBtn = screen.getAllByRole('button', { name: t('common.delete') })[0]!;
    firstDeleteBtn.focus();
    fireEvent.click(firstDeleteBtn);
    await waitFor(() => {
      expect(screen.getByText('Bookmark delete failed')).toBeInTheDocument();
    });
    expect(document.activeElement).toBe(firstDeleteBtn);

    // Deleting first bookmark moves focus to the next row (b2)
    fireEvent.click(firstDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('Newest bookmark')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByText('Middle bookmark').closest('button'));
    });

    // Deleting last bookmark (b3) moves focus to the previous row (b2)
    const remainingDeleteBtns = screen.getAllByRole('button', { name: t('common.delete') });
    remainingDeleteBtns[1]!.focus();
    fireEvent.click(remainingDeleteBtns[1]!);
    await waitFor(() => {
      expect(screen.queryByText('Oldest bookmark')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByText('Middle bookmark').closest('button'));
    });

    // Deleting the sole remaining bookmark falls back to the filter input
    const lastDeleteBtn = screen.getByRole('button', { name: t('common.delete') });
    lastDeleteBtn.focus();
    fireEvent.click(lastDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('Middle bookmark')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(filterInput);
    });
  });
});
