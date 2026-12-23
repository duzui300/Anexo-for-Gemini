import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createDefaultDb } from '../../src/data/defaults';
import type { ConversationSummary } from '../../src/types/conversation';

const NOW = new Date(2026, 9, 24, 15, 30).getTime();

function dayAt(daysAgo: number): number {
  const date = new Date(NOW);
  date.setDate(date.getDate() - daysAgo);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

const mocks = vi.hoisted(() => ({
  indexItems: [] as ConversationSummary[],
  searchItems: [] as ConversationSummary[],
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => 'conv-title',
  useCurrentAccountKey: () => 'u/0',
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: (data: { pages?: Array<{ items: ConversationSummary[] }> } | undefined) =>
    data?.pages?.flatMap((page) => page.items) ?? [],
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => 'ok',
  useConversationIndexPageStatus: () => 'ok',
  useConversationIndex: () => ({
    data: { pages: [{ items: mocks.indexItems, total: mocks.indexItems.length, cursor: null }] },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    paginationPaused: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  }),
  useConversationSearch: (query: string) => ({
    data: query
      ? { pages: [{ items: mocks.searchItems, total: mocks.searchItems.length, cursor: null }] }
      : undefined,
    isPending: false,
    isFetching: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  }),
}));

vi.mock('@/features/conversations/use-debounced-value', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
}));

import { CommandPalette } from '../../src/app/overlay/CommandPalette';
import { SessionBoard } from '../../src/app/overlay/SessionBoard';
import { SidebarBody } from '../../src/app/sidebar/SidebarBody';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';

function summary(id: string, title: string, updateTime: number | null): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    account: 'u/0',
  };
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  mocks.indexItems = [
    summary('conv-bookmark', 'Quarterly planning', dayAt(1)),
    summary('conv-note', 'Release checklist', dayAt(0)),
    summary('conv-folder', 'Infra migration', dayAt(1)),
    summary('conv-title', 'Apollo launch plan', dayAt(0)),
  ];
  mocks.searchItems = [];

  const db = createDefaultDb(NOW);
  db.folders.f1 = {
    id: 'f1',
    name: 'Apollo Squad',
    color: '#1a73e8',
    parentId: null,
    order: 0,
    createdAt: dayAt(5),
    updatedAt: dayAt(5),
  };
  db.conversationFolders['conv-folder'] = 'f1';
  db.notes.n1 = {
    id: 'n1',
    conversationId: 'conv-note',
    messageId: 'm1',
    messageIndex: 0,
    role: 'assistant',
    anchorText: 'Apollo canary metrics look healthy',
    text: 'Sign off before Friday',
    conversationTitle: 'Release checklist',
    createdAt: dayAt(0),
    updatedAt: dayAt(0),
    orphaned: false,
  };
  db.bookmarks.b1 = {
    id: 'b1',
    conversationId: 'conv-bookmark',
    messageId: 'm2',
    messageIndex: 1,
    role: 'assistant',
    preview: 'Apollo budget approval summary',
    conversationTitle: 'Quarterly planning',
    createdAt: dayAt(1),
  };
  useDbStore.setState({ db, hydrated: true, error: null });
});

describe('Unified local metadata search across UI surfaces', () => {
  it('SidebarBody searches metadata, shows match-source hints, and groups into local recency buckets', () => {
    render(<SidebarBody open />);

    const todayHeading = screen.getByText(t('time.today'));
    const yesterdayHeading = screen.getByText(t('time.yesterday'));
    expect(todayHeading).toHaveAttribute('title', t('time.localActivityTooltip'));
    expect(yesterdayHeading).toHaveAttribute('title', t('time.localActivityTooltip'));

    const searchInput = screen.getByLabelText(t('sidebar.search'));
    fireEvent.change(searchInput, { target: { value: 'apollo' } });

    const titleLink = screen.getByRole('link', { name: /Apollo launch plan/ });
    const folderLink = screen.getByRole('link', { name: /Infra migration/ });
    const noteLink = screen.getByRole('link', { name: /Release checklist/ });
    const bookmarkLink = screen.getByRole('link', { name: /Quarterly planning/ });

    // Title match has no extra match-source hint; non-title matches show concise hints.
    expect(within(titleLink).queryByText(t('search.matchFolder'))).not.toBeInTheDocument();
    expect(within(titleLink).queryByText(t('search.matchNote'))).not.toBeInTheDocument();
    expect(within(titleLink).queryByText(t('search.matchBookmark'))).not.toBeInTheDocument();
    expect(within(folderLink).getByText(t('search.matchFolder'))).toBeInTheDocument();
    expect(within(noteLink).getByText(t('search.matchNote'))).toBeInTheDocument();
    expect(within(bookmarkLink).getByText(t('search.matchBookmark'))).toBeInTheDocument();
  });

  it('SessionBoard searches metadata, shows match-source badges, and clarifies local recency buckets', () => {
    render(<SessionBoard onClose={vi.fn()} />);

    expect(screen.getByRole('heading', { name: t('time.today') })).toHaveAttribute(
      'title',
      t('time.localActivityTooltip'),
    );
    expect(screen.getByRole('heading', { name: t('time.yesterday') })).toHaveAttribute(
      'title',
      t('time.localActivityTooltip'),
    );

    const searchInput = screen.getByLabelText(t('board.search'));
    fireEvent.change(searchInput, { target: { value: 'apollo' } });

    const noteCard = screen.getByRole('link', { name: 'Release checklist' }).closest('article')!;
    const bookmarkCard = screen
      .getByRole('link', { name: 'Quarterly planning' })
      .closest('article')!;
    const folderCard = screen.getByRole('link', { name: 'Infra migration' }).closest('article')!;
    const titleCard = screen.getByRole('link', { name: 'Apollo launch plan' }).closest('article')!;

    expect(within(noteCard).getByText(t('search.matchNote'))).toBeInTheDocument();
    expect(within(bookmarkCard).getByText(t('search.matchBookmark'))).toBeInTheDocument();
    expect(within(folderCard).getByText(t('search.matchFolder'))).toBeInTheDocument();
    expect(within(titleCard).queryByText(t('search.matchFolder'))).not.toBeInTheDocument();
    expect(within(titleCard).queryByText(t('search.matchNote'))).not.toBeInTheDocument();
    expect(within(titleCard).queryByText(t('search.matchBookmark'))).not.toBeInTheDocument();
  });

  it('CommandPalette ranks title matches ahead of folder, note, and bookmark matches with hints', async () => {
    render(<CommandPalette />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'apollo' } });

    await waitFor(() => {
      const chatGroup = screen.getByRole('group', { name: t('palette.chats') });
      const options = within(chatGroup).getAllByRole('option');
      expect(options.map((option) => option.id)).toEqual([
        'ax-palette-item-chat:conv-title',
        'ax-palette-item-chat:conv-folder',
        'ax-palette-item-chat:conv-note',
        'ax-palette-item-chat:conv-bookmark',
      ]);
      expect(within(options[0]!).queryByText(t('search.matchFolder'))).not.toBeInTheDocument();
      expect(within(options[1]!).getByText(t('search.matchFolder'))).toBeInTheDocument();
      expect(within(options[2]!).getByText(t('search.matchNote'))).toBeInTheDocument();
      expect(within(options[3]!).getByText(t('search.matchBookmark'))).toBeInTheDocument();
    });
  });
});
