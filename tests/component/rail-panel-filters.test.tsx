import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createDefaultDb } from '../../src/data/defaults';
import type { ConversationDetail } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-a' as string | null,
  detail: null as ConversationDetail | null,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({ data: mocks.detail }),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: vi.fn(async () => {}),
}));

import { BookmarksPanel } from '../../src/app/rail/BookmarksPanel';
import { NotesPanel } from '../../src/app/rail/NotesPanel';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';

beforeEach(() => {
  mocks.conversationId = 'conv-a';
  mocks.detail = {
    id: 'conv-a',
    title: 'Design Review',
    createTime: null,
    updateTime: null,
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: 'How should we cache tokens?',
        hasCode: false,
        createTime: null,
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Use short TTLs with refresh.',
        hasCode: false,
        createTime: null,
      },
    ],
  };

  const db = createDefaultDb(1_000);
  db.notes = {
    n1: {
      id: 'n1',
      conversationId: 'conv-a',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      anchorText: 'Token cache strategy',
      text: 'Verify Redis eviction policy',
      conversationTitle: 'Design Review',
      createdAt: 100,
      updatedAt: 200,
      orphaned: false,
    },
    n2: {
      id: 'n2',
      conversationId: 'conv-b',
      messageId: 'm9',
      messageIndex: 2,
      role: 'assistant',
      anchorText: 'Shader pipeline anchor',
      text: 'Check WebGL fallback',
      conversationTitle: 'Graphics Sprint',
      createdAt: 150,
      updatedAt: 300,
      orphaned: false,
    },
  };
  db.bookmarks = {
    b1: {
      id: 'b1',
      conversationId: 'conv-a',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      preview: 'Short TTLs with refresh token rotation',
      conversationTitle: 'Design Review',
      createdAt: 200,
    },
    b2: {
      id: 'b2',
      conversationId: 'conv-b',
      messageId: 'm8',
      messageIndex: 0,
      role: 'assistant',
      preview: 'Compute shader dispatch dimensions',
      conversationTitle: 'Graphics Sprint',
      createdAt: 300,
    },
  };
  useDbStore.setState({ db, hydrated: true, error: null });
});

describe('NotesPanel text filter', () => {
  it('filters notes by text, anchor text, and conversation title across Current and All scopes', () => {
    render(<NotesPanel />);

    const input = screen.getByLabelText(t('rail.notesFilter'));

    // Current scope: matches note text
    fireEvent.change(input, { target: { value: 'redis' } });
    expect(screen.getByText('Verify Redis eviction policy')).toBeInTheDocument();

    // Current scope: matches anchor text
    fireEvent.change(input, { target: { value: 'token cache' } });
    expect(screen.getByText('Verify Redis eviction policy')).toBeInTheDocument();

    // Current scope: non-match shows empty state and does NOT auto-open the composer
    fireEvent.change(input, { target: { value: 'shader' } });
    expect(screen.getByText(t('rail.notesNoMatch'))).toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: t('rail.notesPlaceholder') }),
    ).not.toBeInTheDocument();

    // Switch to All scope: same query now matches conv-b note anchor
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    expect(screen.getByText('Check WebGL fallback')).toBeInTheDocument();
    expect(screen.queryByText('Verify Redis eviction policy')).not.toBeInTheDocument();

    // All scope: matches conversation title
    fireEvent.change(input, { target: { value: 'graphics sprint' } });
    expect(screen.getByText('Check WebGL fallback')).toBeInTheDocument();

    // Clear button resets filter and restores all notes in All scope
    fireEvent.click(screen.getByRole('button', { name: t('rail.clearFilter') }));
    expect(input).toHaveValue('');
    expect(screen.getByText('Verify Redis eviction policy')).toBeInTheDocument();
    expect(screen.getByText('Check WebGL fallback')).toBeInTheDocument();
  });
});

describe('BookmarksPanel text filter', () => {
  it('filters bookmarks by preview and conversation title across Current and All scopes', () => {
    render(<BookmarksPanel />);

    const input = screen.getByLabelText(t('rail.bookmarksFilter'));

    // Current scope: matches preview text
    fireEvent.change(input, { target: { value: 'rotation' } });
    expect(screen.getByText('Short TTLs with refresh token rotation')).toBeInTheDocument();

    // Current scope: non-match shows empty state
    fireEvent.change(input, { target: { value: 'compute shader' } });
    expect(screen.getByText(t('rail.bookmarksNoMatch'))).toBeInTheDocument();

    // Switch to All scope: matches conv-b bookmark preview
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    expect(screen.getByText('Compute shader dispatch dimensions')).toBeInTheDocument();
    expect(screen.queryByText('Short TTLs with refresh token rotation')).not.toBeInTheDocument();

    // All scope: matches conversation title
    fireEvent.change(input, { target: { value: 'design review' } });
    expect(screen.getByText('Short TTLs with refresh token rotation')).toBeInTheDocument();
    expect(screen.queryByText('Compute shader dispatch dimensions')).not.toBeInTheDocument();

    // Clear button resets filter and restores all bookmarks in All scope
    fireEvent.click(screen.getByRole('button', { name: t('rail.clearFilter') }));
    expect(input).toHaveValue('');
    expect(screen.getByText('Short TTLs with refresh token rotation')).toBeInTheDocument();
    expect(screen.getByText('Compute shader dispatch dimensions')).toBeInTheDocument();
  });
});
