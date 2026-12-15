import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultDb } from '../../src/data/defaults';
import type { ConversationDetail } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-a' as string | null,
  detail: null as ConversationDetail | null,
  dispatchAndCommit: vi.fn(async () => ({})),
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
  jumpToMessage: vi.fn(async () => {}),
}));

import { NotesPanel } from '../../src/app/rail/NotesPanel';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';
import { useUiStore } from '../../src/stores/ui-store';

beforeEach(() => {
  mocks.conversationId = 'conv-a';
  mocks.detail = {
    id: 'conv-a',
    title: 'Conversation A',
    createTime: null,
    updateTime: null,
    messages: [
      {
        id: 'a-user',
        role: 'user',
        text: 'Current question',
        hasCode: false,
        createTime: null,
      },
      {
        id: 'a-assistant',
        role: 'assistant',
        text: 'Current answer',
        hasCode: false,
        createTime: null,
      },
    ],
  };
  const db = createDefaultDb(1000);
  db.notes.existing = {
    id: 'existing',
    conversationId: 'conv-a',
    messageId: 'a-user',
    messageIndex: 0,
    role: 'user',
    anchorText: 'Current question',
    text: 'Existing note',
    conversationTitle: 'Conversation A',
    createdAt: 1,
    updatedAt: 1,
    orphaned: false,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
  useUiStore.setState({
    noteTarget: {
      conversationId: 'conv-b',
      conversationTitle: 'Conversation B',
      messageId: 'b-user',
      messageIndex: 4,
      role: 'user',
      anchorText: 'Another conversation target',
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('NotesPanel note target', () => {
  it('does not auto-open the composer for a target left from another conversation', () => {
    render(<NotesPanel />);

    expect(
      screen.queryByRole('textbox', { name: t('rail.notesPlaceholder') }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('rail.addNote') })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));

    expect(screen.getByRole('textbox', { name: t('rail.notesPlaceholder') })).toBeInTheDocument();
    expect(screen.getByText('Current answer')).toBeInTheDocument();
  });
});
