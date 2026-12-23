import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { UiSettings } from '@/data/schema';
import type { ConversationDetail } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-minimap' as string | null,
  detail: null as ConversationDetail | null,
  isLoading: false,
  error: null as Error | string | null,
  refetch: vi.fn(),
  jumpToMessage: vi.fn(async () => true),
  dispatchAndCommit: vi.fn(async () => ({})),
  updateSettings: vi.fn(async (_patch: { ui?: Partial<UiSettings> }) => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({
    data: mocks.detail,
    isLoading: mocks.isLoading,
    error: mocks.error,
    refetch: mocks.refetch,
  }),
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: mocks.jumpToMessage,
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

import { MinimapPanel } from '@/app/rail/MinimapPanel';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';

function seedDb(ui: Partial<UiSettings> = {}, features?: { bookmarks?: boolean; notes?: boolean }) {
  const db = createDefaultDb(1_000);
  db.settings.features.bookmarks = features?.bookmarks ?? true;
  db.settings.features.notes = features?.notes ?? true;
  db.settings.ui = { ...db.settings.ui, minimapDepth: 'all', minimapCodeOnly: false, ...ui };
  useDbStore.setState({ db, hydrated: true, error: null });
  return db;
}

beforeEach(() => {
  mocks.conversationId = 'conv-minimap';
  mocks.isLoading = false;
  mocks.error = null;
  mocks.detail = {
    id: 'conv-minimap',
    title: 'Minimap Demo',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'm1', role: 'user', text: 'How do I sort an array?', hasCode: false, createTime: null },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Use ```ts\narr.sort()\n``` for sorting.',
        hasCode: true,
        createTime: null,
      },
      {
        id: 'm3',
        role: 'user',
        text: 'What about custom comparators?',
        hasCode: false,
        createTime: null,
      },
      {
        id: 'm4',
        role: 'assistant',
        text: 'Pass a compare function in your code.',
        hasCode: false,
        createTime: null,
      },
    ],
  };
  mocks.refetch.mockClear();
  mocks.jumpToMessage.mockClear();
  mocks.dispatchAndCommit.mockReset();
  mocks.dispatchAndCommit.mockResolvedValue({});
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockImplementation(async (patch) => {
    if (patch.ui) {
      const current = useDbStore.getState().db;
      useDbStore.setState({
        db: {
          ...current,
          settings: {
            ...current.settings,
            ui: { ...current.settings.ui, ...patch.ui },
          },
        },
      });
    }
    return undefined;
  });
  seedDb();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('MinimapPanel', () => {
  it('renders empty state when no conversation is active', () => {
    mocks.conversationId = null;
    render(<MinimapPanel />);
    expect(screen.getByText(t('rail.minimapEmpty'))).toBeInTheDocument();
  });

  it('filters by query, toggles prompts/all depth and code-only mode, and clears filters', () => {
    const { container } = render(<MinimapPanel />);

    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(4);

    // Toggle prompts depth
    fireEvent.click(screen.getByRole('button', { name: t('rail.viewPrompts') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { minimapDepth: 'prompts' } });
    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(2);

    // Toggle back to all
    fireEvent.click(screen.getByRole('button', { name: t('rail.all') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { minimapDepth: 'all' } });
    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(4);

    // Toggle code-only filter (matches m2 via hasCode and m4 via "code" word)
    fireEvent.click(screen.getByRole('button', { name: t('rail.code') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { minimapCodeOnly: true } });
    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(2);

    // Query search that matches nothing shows empty state with Clear filters button
    const searchInput = screen.getByLabelText(t('rail.filter'));
    fireEvent.change(searchInput, { target: { value: 'nonexistent-needle' } });
    expect(screen.getByText(t('rail.minimapHint'))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('rail.clearFilters') }));
    expect(searchInput).toHaveValue('');
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { minimapDepth: 'all', minimapCodeOnly: false },
    });
    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(4);

    // Search by 1-based message index
    fireEvent.change(searchInput, { target: { value: '3' } });
    expect(container.querySelectorAll('.ax-outline-row')).toHaveLength(1);
    expect(screen.getByText('What about custom comparators?')).toBeInTheDocument();
  });

  it('disables prompts depth toggle when conversation has no user messages', () => {
    mocks.detail = {
      id: 'conv-minimap',
      title: 'Assistant Only',
      createTime: null,
      updateTime: null,
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: 'Only assistant message',
          hasCode: false,
          createTime: null,
        },
      ],
    };
    render(<MinimapPanel />);
    const promptsBtn = screen.getByRole('button', { name: t('rail.viewPrompts') });
    expect(promptsBtn).toBeDisabled();
    expect(promptsBtn).toHaveAttribute('title', t('rail.noPrompts'));
  });

  it('supports keyboard shortcuts ArrowDown/ArrowUp/j/k/Enter with IME guard and b bookmark toggle', async () => {
    const { container } = render(<MinimapPanel />);
    const panel = container.querySelector<HTMLElement>('.ax-minimap')!;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ax-outline-row'));

    // Navigate on panel container with j / k / ArrowDown / ArrowUp
    fireEvent.keyDown(panel, { key: 'j' });
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(panel, { key: 'ArrowDown' });
    expect(rows[2]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(panel, { key: 'k' });
    expect(rows[1]).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(panel, { key: 'ArrowUp' });
    expect(rows[0]).toHaveAttribute('data-focused', 'true');

    // Composing Enter is ignored
    fireEvent.keyDown(panel, { key: 'Enter', isComposing: true });
    expect(mocks.jumpToMessage).not.toHaveBeenCalled();

    // Normal Enter on panel jumps to focused row
    fireEvent.keyDown(panel, { key: 'Enter' });
    expect(mocks.jumpToMessage).toHaveBeenCalledWith({
      messageId: 'm1',
      index: 0,
      total: 4,
      preview: 'How do I sort an array?',
      role: 'user',
    });

    // 'b' shortcut toggles bookmark on focused row
    fireEvent.keyDown(panel, { key: 'b' });
    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'bookmark/add',
          bookmark: expect.objectContaining({
            conversationId: 'conv-minimap',
            messageId: 'm1',
            messageIndex: 0,
            role: 'user',
          }),
        }),
      );
    });

    // 'j' and 'b' inside filter input do not trigger panel shortcuts
    mocks.dispatchAndCommit.mockClear();
    const input = screen.getByLabelText(t('rail.filter'));
    fireEvent.keyDown(input, { key: 'j' });
    expect(rows[0]).toHaveAttribute('data-focused', 'true');
    fireEvent.keyDown(input, { key: 'b' });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();
  });

  it('toggles existing bookmarks off, handles bookmark errors, and opens note target', async () => {
    const db = seedDb();
    db.bookmarks.bm1 = {
      id: 'bm1',
      conversationId: 'conv-minimap',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      preview: 'How do I sort an array?',
      conversationTitle: 'Minimap Demo',
      createdAt: 100,
    };
    useDbStore.setState({ db, hydrated: true, error: null });

    render(<MinimapPanel />);

    // Remove existing bookmark on m1
    fireEvent.click(screen.getByRole('button', { name: t('rail.removeBookmark') }));
    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
        kind: 'bookmark/remove',
        id: 'bm1',
      });
    });

    // Surface error when bookmark commit fails
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Bookmark write failed'));
    const addButtons = screen.getAllByRole('button', { name: t('rail.addBookmark') });
    fireEvent.click(addButtons[0]!);
    await waitFor(() => {
      expect(screen.getByText('Bookmark write failed')).toBeInTheDocument();
    });

    // Open note target sets uiStore.noteTarget and switches rail to notes tab
    const noteButtons = screen.getAllByRole('button', { name: t('rail.addNote') });
    fireEvent.click(noteButtons[1]!);

    expect(useUiStore.getState().noteTarget).toEqual({
      conversationId: 'conv-minimap',
      conversationTitle: 'Minimap Demo',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      anchorText: 'Use ```ts\narr.sort()\n``` for sorting.',
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'notes', railOpen: true },
    });
  });

  it('renders loading skeleton and error retry button', () => {
    mocks.isLoading = true;
    mocks.detail = null;
    const { rerender } = render(<MinimapPanel />);

    expect(screen.getByLabelText(t('rail.minimapLoading'))).toBeInTheDocument();

    act(() => {
      mocks.isLoading = false;
      mocks.error = new Error('Network unavailable');
    });
    rerender(<MinimapPanel />);

    expect(screen.getByText('Network unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.retry') }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });
});
