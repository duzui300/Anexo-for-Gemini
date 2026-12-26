import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import type { ConversationDetail } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-a' as string | null,
  detail: null as ConversationDetail | null,
  dispatchAndCommit: vi.fn(async (_command?: DbCommand) => ({})),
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

import { NotesPanel } from '@/app/rail/NotesPanel';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { runLatestUndo, useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';

function seedNotes(includeCurrent = true, includeOther = true) {
  const db = createDefaultDb(1_000);
  if (includeCurrent) {
    db.notes.n1 = {
      id: 'n1',
      conversationId: 'conv-a',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      anchorText: 'First user prompt',
      text: 'Remember to benchmark this',
      conversationTitle: 'Design Doc',
      createdAt: 100,
      updatedAt: 200,
      orphaned: false,
    };
  }
  if (includeOther) {
    db.notes.n2 = {
      id: 'n2',
      conversationId: 'conv-b',
      messageId: 'm8',
      messageIndex: 3,
      role: 'assistant',
      anchorText: 'Other chat anchor',
      text: 'Follow up with infra team',
      conversationTitle: 'Infra Review',
      createdAt: 150,
      updatedAt: 300,
      orphaned: false,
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
    title: 'Design Doc',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'm1', role: 'user', text: 'First user prompt', hasCode: false, createTime: null },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Latest assistant reply',
        hasCode: false,
        createTime: null,
      },
    ],
  };
  mocks.dispatchAndCommit.mockReset();
  mocks.dispatchAndCommit.mockResolvedValue({});
  mocks.jumpToMessage.mockClear();
  mocks.setPendingJump.mockReset();
  mocks.setPendingJump.mockResolvedValue(undefined);
  mocks.cachedConversationRoute.mockReset();
  mocks.cachedConversationRoute.mockResolvedValue(null);
  mocks.buildConversationUrlForAccount.mockClear();
  seedNotes();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('NotesPanel', () => {
  it('adds a note via button and Cmd/Ctrl+Enter and dismisses composer with Escape', async () => {
    useUiStore.setState({
      noteTarget: {
        conversationId: 'conv-a',
        conversationTitle: 'Design Doc',
        messageId: 'm2',
        messageIndex: 1,
        role: 'assistant',
        anchorText: 'Latest assistant reply',
      },
    });

    render(<NotesPanel />);

    const textarea = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.change(textarea, { target: { value: 'New note via button' } });
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));

    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'note/add',
          note: expect.objectContaining({
            conversationId: 'conv-a',
            messageId: 'm2',
            messageIndex: 1,
            text: 'New note via button',
          }),
        }),
      );
      expect(useUiStore.getState().noteTarget).toBeNull();
    });

    // Re-open composer and save with Ctrl+Enter
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const nextTextarea = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.change(nextTextarea, { target: { value: 'Saved via shortcut' } });
    fireEvent.keyDown(nextTextarea, { key: 'Enter', ctrlKey: true });

    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'note/add',
          note: expect.objectContaining({ text: 'Saved via shortcut' }),
        }),
      );
    });

    // Re-open composer and dismiss with Escape
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const escTextarea = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.keyDown(escTextarea, { key: 'Escape' });
    expect(
      screen.queryByRole('textbox', { name: t('rail.notesPlaceholder') }),
    ).not.toBeInTheDocument();
  });

  it('supports inline editing with Save, Cmd+Enter, and Escape cancellation', async () => {
    render(<NotesPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('rail.editNote') }));
    const editBox = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    expect(editBox).toHaveValue('Remember to benchmark this');

    // Escape cancels editing without committing
    fireEvent.keyDown(editBox, { key: 'Escape' });
    expect(
      screen.queryByRole('textbox', { name: t('rail.notesPlaceholder') }),
    ).not.toBeInTheDocument();
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Edit and save with Meta+Enter
    fireEvent.click(screen.getByRole('button', { name: t('rail.editNote') }));
    const editBox2 = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.change(editBox2, { target: { value: 'Updated benchmark note' } });
    fireEvent.keyDown(editBox2, { key: 'Enter', metaKey: true });

    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
        kind: 'note/update',
        id: 'n1',
        patch: { text: 'Updated benchmark note' },
      });
    });

    // Edit error surfaces inline
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Update failed'));
    fireEvent.click(screen.getByRole('button', { name: t('rail.editNote') }));
    fireEvent.click(screen.getByRole('button', { name: t('common.save') }));
    await waitFor(() => {
      expect(screen.getByText('Update failed')).toBeInTheDocument();
    });
  });

  it('deletes a note with showUndoToast rollback and surfaces delete errors', async () => {
    render(<NotesPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
        kind: 'note/remove',
        id: 'n1',
      });
      expect(useToastStore.getState().toast?.message).toBe(t('toast.noteDeleted'));
      expect(useToastStore.getState().undoStack).toHaveLength(1);
    });

    await runLatestUndo();
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'note/add',
      note: expect.objectContaining({
        id: 'n1',
        text: 'Remember to benchmark this',
      }),
    });

    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Remove note failed'));
    fireEvent.click(screen.getByRole('button', { name: t('common.delete') }));
    await waitFor(() => {
      expect(screen.getByText('Remove note failed')).toBeInTheDocument();
    });
  });

  it('handles missing target empty state, scope switching, and same-chat vs cross-chat jumps', async () => {
    mocks.conversationId = null;
    mocks.detail = null;
    seedNotes(false, true);

    const { rerender } = render(<NotesPanel />);

    expect(screen.getByText(t('rail.notesNoTarget'))).toBeInTheDocument();
    expect(screen.getByText(t('rail.notesEmpty'))).toBeInTheDocument();

    // Switch to all scope via View All Notes button
    fireEvent.click(screen.getByRole('button', { name: t('rail.viewAllNotes', { count: 1 }) }));
    expect(screen.getByText('Follow up with infra team')).toBeInTheDocument();

    // Cross-chat jump stores pending jump and calls window.location.assign
    mocks.cachedConversationRoute.mockResolvedValueOnce({ account: '1' });
    fireEvent.click(screen.getByText('Follow up with infra team'));

    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith('https://gemini.google.com/u/1/app/conv-b');
    });
    expect(mocks.setPendingJump).toHaveBeenCalledWith({
      conversationId: 'conv-b',
      messageId: 'm8',
      messageIndex: 3,
      preview: 'Other chat anchor',
      role: 'assistant',
      passageAnchor: true,
    });

    // Same-chat jump calls jumpToMessage
    mocks.conversationId = 'conv-a';
    mocks.detail = {
      id: 'conv-a',
      title: 'Design Doc',
      createTime: null,
      updateTime: null,
      messages: [
        { id: 'm1', role: 'user', text: 'First user prompt', hasCode: false, createTime: null },
      ],
    };
    act(() => {
      seedNotes(true, false);
    });
    rerender(<NotesPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('rail.currentChat') }));
    fireEvent.click(screen.getByText('Remember to benchmark this'));
    await waitFor(() => {
      expect(mocks.jumpToMessage).toHaveBeenCalledWith({
        messageId: 'm1',
        index: 0,
        total: 1,
        preview: 'First user prompt',
        role: 'user',
        passageAnchor: true,
      });
    });
  });

  it('restores focus to the filter input after clicking inline and empty-state clear buttons', () => {
    render(<NotesPanel />);

    const filterInput = screen.getByRole('textbox', { name: t('rail.notesFilter') });
    fireEvent.change(filterInput, { target: { value: 'benchmark' } });

    const inlineClear = document.querySelector<HTMLButtonElement>('.ax-rail__search-clear')!;
    inlineClear.focus();
    fireEvent.click(inlineClear);
    expect(document.activeElement).toBe(filterInput);

    fireEvent.change(filterInput, { target: { value: 'no-such-note' } });
    const emptyClear = screen
      .getAllByRole('button', { name: t('rail.clearFilter') })
      .find((button) => !button.classList.contains('ax-rail__search-clear'))!;
    emptyClear.focus();
    fireEvent.click(emptyClear);
    expect(document.activeElement).toBe(filterInput);
  });

  it('restores focus to compose trigger after draft save, cancel, and Escape, and to edit button after inline edit save, cancel, and Escape', async () => {
    mocks.dispatchAndCommit.mockImplementation(async (command?: DbCommand) => {
      if (command) {
        const current = useDbStore.getState().db;
        useDbStore.setState({ db: applyCommand(current, command) });
      }
      return {};
    });

    render(<NotesPanel />);

    // Draft cancel restores focus to compose trigger
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const cancelDraftBtn = screen.getByRole('button', { name: t('common.cancel') });
    cancelDraftBtn.focus();
    fireEvent.click(cancelDraftBtn);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('rail.addNote') }));

    // Draft Escape restores focus to compose trigger
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const draftBox = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    draftBox.focus();
    fireEvent.keyDown(draftBox, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('rail.addNote') }));

    // Draft save restores focus to compose trigger
    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const draftBox2 = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.change(draftBox2, { target: { value: 'Saved focus note' } });
    const addBtn = screen.getByRole('button', { name: t('rail.addNote') });
    addBtn.focus();
    fireEvent.click(addBtn);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        document.querySelector<HTMLButtonElement>('.ax-notes__compose-trigger'),
      );
    });

    // Inline edit cancel restores focus to that note's edit button
    const editButtons = screen.getAllByRole('button', { name: t('rail.editNote') });
    fireEvent.click(editButtons[0]!);
    const cancelEditBtn = screen.getByRole('button', { name: t('common.cancel') });
    cancelEditBtn.focus();
    fireEvent.click(cancelEditBtn);
    expect(document.activeElement).toBe(
      screen.getAllByRole('button', { name: t('rail.editNote') })[0],
    );

    // Inline edit Escape restores focus to that note's edit button
    fireEvent.click(screen.getAllByRole('button', { name: t('rail.editNote') })[0]!);
    const editBox = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    editBox.focus();
    fireEvent.keyDown(editBox, { key: 'Escape' });
    expect(document.activeElement).toBe(
      screen.getAllByRole('button', { name: t('rail.editNote') })[0],
    );

    // Inline edit save restores focus to that note's edit button
    fireEvent.click(screen.getAllByRole('button', { name: t('rail.editNote') })[0]!);
    const editBox2 = screen.getByRole('textbox', { name: t('rail.notesPlaceholder') });
    fireEvent.change(editBox2, { target: { value: 'Edited focus note' } });
    const saveEditBtn = screen.getByRole('button', { name: t('common.save') });
    saveEditBtn.focus();
    fireEvent.click(saveEditBtn);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getAllByRole('button', { name: t('rail.editNote') })[0],
      );
    });
  });

  it('restores focus to neighbor row, draft textarea, or filter input on note deletion and keeps focus on failed actions', async () => {
    const db = createDefaultDb(1_000);
    db.notes.n1 = {
      id: 'n1',
      conversationId: 'conv-a',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      anchorText: 'First',
      text: 'Newest note',
      conversationTitle: 'Design Doc',
      createdAt: 100,
      updatedAt: 300,
      orphaned: false,
    };
    db.notes.n2 = {
      id: 'n2',
      conversationId: 'conv-a',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      anchorText: 'Second',
      text: 'Older note',
      conversationTitle: 'Design Doc',
      createdAt: 100,
      updatedAt: 200,
      orphaned: false,
    };
    useDbStore.setState({ db, hydrated: true, error: null });

    mocks.dispatchAndCommit.mockImplementation(async (command?: DbCommand) => {
      if (command) {
        const current = useDbStore.getState().db;
        useDbStore.setState({ db: applyCommand(current, command) });
      }
      return {};
    });

    const { rerender } = render(<NotesPanel />);

    // Failed delete keeps focus on the retryable delete button
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Delete failed'));
    const firstDeleteBtn = screen.getAllByRole('button', { name: t('common.delete') })[0]!;
    firstDeleteBtn.focus();
    fireEvent.click(firstDeleteBtn);
    await waitFor(() => {
      expect(screen.getByText('Delete failed')).toBeInTheDocument();
    });
    expect(document.activeElement).toBe(firstDeleteBtn);

    // Deleting first note moves focus to the next surviving note row
    fireEvent.click(firstDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('Newest note')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByText('Older note').closest('button'));
    });

    // Deleting the last note flips showComposer to true and focuses the draft textarea
    const lastDeleteBtn = screen.getByRole('button', { name: t('common.delete') });
    lastDeleteBtn.focus();
    fireEvent.click(lastDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('Older note')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: t('rail.notesPlaceholder') }),
      );
    });

    // When there is no note target (no active conversation), deleting the last visible note falls back to filter input
    mocks.conversationId = null;
    mocks.detail = null;
    act(() => {
      seedNotes(false, true);
    });
    rerender(<NotesPanel />);
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    const crossChatDeleteBtn = screen.getByRole('button', { name: t('common.delete') });
    crossChatDeleteBtn.focus();
    fireEvent.click(crossChatDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('Follow up with infra team')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: t('rail.notesFilter') }),
      );
    });
  });
});
