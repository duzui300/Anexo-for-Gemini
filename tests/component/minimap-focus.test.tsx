import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createDefaultDb } from '../../src/data/defaults';
import type { ConversationDetail } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-minimap' as string | null,
  detail: null as ConversationDetail | null,
  jumpToMessage: vi.fn(async () => {}),
  dispatchAndCommit: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({
    data: mocks.detail,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: mocks.jumpToMessage,
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

import { MinimapPanel } from '../../src/app/rail/MinimapPanel';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';

beforeEach(() => {
  mocks.conversationId = 'conv-minimap';
  mocks.detail = {
    id: 'conv-minimap',
    title: 'Minimap Conversation',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'msg-0', role: 'user', text: 'First user prompt', hasCode: false, createTime: null },
      {
        id: 'msg-1',
        role: 'assistant',
        text: 'Second assistant answer',
        hasCode: false,
        createTime: null,
      },
      { id: 'msg-2', role: 'user', text: 'Third user prompt', hasCode: false, createTime: null },
    ],
  };
  mocks.jumpToMessage.mockClear();
  mocks.dispatchAndCommit.mockClear();
  mocks.updateSettings.mockClear();

  const db = createDefaultDb(1000);
  db.settings.features.bookmarks = true;
  db.settings.features.notes = true;
  db.settings.ui.minimapDepth = 'all';
  useDbStore.setState({ db, hydrated: true, error: null });
});

describe('MinimapPanel keyboard focus and Enter handling', () => {
  it('syncs data-focused on row focus and jumps to that exact message on Enter', async () => {
    const user = userEvent.setup();
    const { container } = render(<MinimapPanel />);

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ax-outline-row'));
    const rowButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ax-outline-row__main'),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAttribute('data-focused', 'true');

    // Focusing the third row button (simulating Tab traversal) updates data-focused
    act(() => {
      rowButtons[2]!.focus();
    });
    expect(rows[2]).toHaveAttribute('data-focused', 'true');
    expect(rows[0]).toHaveAttribute('data-focused', 'false');

    // Pressing Enter activates the focused button and jumps to msg-2, not a stale index
    await user.keyboard('{Enter}');
    expect(mocks.jumpToMessage).toHaveBeenCalledTimes(1);
    expect(mocks.jumpToMessage).toHaveBeenCalledWith({
      messageId: 'msg-2',
      index: 2,
      total: 3,
      preview: 'Third user prompt',
      role: 'user',
    });
  });

  it('syncs data-focused when focusing row action buttons and lets Enter activate the action', async () => {
    const user = userEvent.setup();
    const { container } = render(<MinimapPanel />);

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ax-outline-row'));
    const bookmarkButtons = screen.getAllByRole('button', { name: t('rail.addBookmark') });

    act(() => {
      bookmarkButtons[1]!.focus();
    });
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    await user.keyboard('{Enter}');
    expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(1);
    expect(mocks.jumpToMessage).not.toHaveBeenCalled();
  });

  it('updates aria-activedescendant and data-focused from the filter input and jumps on Enter', () => {
    const { container } = render(<MinimapPanel />);

    const input = screen.getByLabelText(t('rail.filter'));
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ax-outline-row'));

    act(() => {
      input.focus();
    });
    expect(input).toHaveAttribute('aria-activedescendant', rows[0]!.id);
    expect(rows[0]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(input);
    expect(input).toHaveAttribute('aria-activedescendant', rows[1]!.id);
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', rows[2]!.id);
    expect(rows[2]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', rows[1]!.id);
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    // IME composing Enter does not jump
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(mocks.jumpToMessage).not.toHaveBeenCalled();

    // Normal Enter jumps to the highlighted row (index 1)
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.jumpToMessage).toHaveBeenCalledTimes(1);
    expect(mocks.jumpToMessage).toHaveBeenCalledWith({
      messageId: 'msg-1',
      index: 1,
      total: 3,
      preview: 'Second assistant answer',
      role: 'assistant',
    });
  });

  it('moves DOM focus and scrolls into view on ArrowDown, ArrowUp, j, and k while focused in the list', () => {
    const { container } = render(<MinimapPanel />);

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ax-outline-row'));
    const rowButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ax-outline-row__main'),
    );
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');

    act(() => {
      rowButtons[0]!.focus();
    });

    fireEvent.keyDown(rowButtons[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowButtons[1]);
    expect(rows[1]).toHaveAttribute('data-focused', 'true');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    fireEvent.keyDown(rowButtons[1]!, { key: 'j' });
    expect(document.activeElement).toBe(rowButtons[2]);
    expect(rows[2]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(rowButtons[2]!, { key: 'k' });
    expect(document.activeElement).toBe(rowButtons[1]);
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(rowButtons[1]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rowButtons[0]);
    expect(rows[0]).toHaveAttribute('data-focused', 'true');
  });
});
