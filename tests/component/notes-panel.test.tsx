import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { ConversationDetail } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-a' as string | null,
  detail: null as ConversationDetail | null,
  dispatchAndCommit: vi.fn(async () => ({})),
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
    seedNotes(true, false);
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
});
