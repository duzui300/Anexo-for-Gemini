import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import type { ConversationDetail, ConversationSummary } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-1' as string | null,
  exportOpenConversation: vi.fn(),
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/export/open-chat-export', () => ({
  exportOpenConversation: mocks.exportOpenConversation,
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
  dispatchAndCommit: vi.fn(async () => ({})),
}));

vi.mock('@/platform/messaging', () => ({
  request: vi.fn(async () => true),
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: vi.fn(async () => {}),
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [],
  isPaginationPausedStatus: () => false,
  useConversationIndexPageStatus: () => null,
  useConversationIndex: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useConversationSearch: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useConversationDetail: () => ({
    data: mocks.conversationId
      ? ({
          id: mocks.conversationId,
          title: 'Active chat',
          createTime: null,
          updateTime: null,
          messages: [{ id: 'm1', role: 'user', text: 'Hello', createTime: null }],
        } satisfies ConversationDetail)
      : null,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

import { CommandPalette } from '@/app/overlay/CommandPalette';
import { RailApp } from '@/app/rail/App';
import { ConversationSection } from '@/app/sidebar/ConversationSection';
import { dispatchTrustedKeyDown } from './helpers';

const conversations: ConversationSummary[] = [
  {
    id: 'conv-1',
    title: 'Active chat',
    createTime: 1000,
    updateTime: Date.now(),
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    routeKind: 'app',
  },
];

function seedDb(exportEnabled: boolean): void {
  const db = createDefaultDb(1000);
  db.settings.features.export = exportEnabled;
  db.settings.features.rightRail = true;
  db.settings.ui.railOpen = true;
  db.settings.ui.railTab = 'minimap';
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  mocks.conversationId = 'conv-1';
  mocks.exportOpenConversation.mockReset();
  mocks.exportOpenConversation.mockResolvedValue({ ok: true, format: 'pdf' });
  mocks.updateSettings.mockReset();
  seedDb(true);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('Export entry points across sidebar, Quick Switch, and right rail', () => {
  it('exposes Markdown, HTML, and PDF export in the sidebar row menu and surfaces inline error notices', async () => {
    mocks.exportOpenConversation.mockResolvedValueOnce({
      ok: false,
      reason: 'print_blocked',
      message: t('export.printBlocked'),
    });

    render(
      <ConversationSection
        items={conversations}
        total={1}
        loading={false}
        error={null}
        hasNextPage={false}
        isFetchingNextPage={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        searchQuery=""
        selected="all"
        knownConversationIds={['conv-1']}
        folders={{}}
        assignments={{}}
        bulkEnabled={false}
        exportEnabled={true}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: t('sidebar.more') }));
    expect(screen.getByRole('menuitem', { name: t('sidebar.exportMarkdown') })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.exportHtml') })).toBeInTheDocument();
    const pdfItem = screen.getByRole('menuitem', { name: t('sidebar.exportPdf') });
    expect(pdfItem).toBeInTheDocument();

    fireEvent.click(pdfItem);
    await waitFor(() => {
      expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
        conversationId: 'conv-1',
        format: 'pdf',
      });
      expect(screen.getByText(t('export.printBlocked'))).toBeInTheDocument();
    });
  });

  it('hides sidebar export items when exportEnabled is false or no conversation is open', () => {
    mocks.conversationId = null;
    const { rerender } = render(
      <ConversationSection
        items={conversations}
        total={1}
        loading={false}
        error={null}
        hasNextPage={false}
        isFetchingNextPage={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        searchQuery=""
        selected="all"
        knownConversationIds={['conv-1']}
        folders={{}}
        assignments={{}}
        bulkEnabled={false}
        exportEnabled={true}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: t('sidebar.more') }));
    expect(screen.queryByRole('menuitem', { name: t('sidebar.exportPdf') })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: t('sidebar.exportMarkdown') })).toBeNull();

    mocks.conversationId = 'conv-1';
    rerender(
      <ConversationSection
        items={conversations}
        total={1}
        loading={false}
        error={null}
        hasNextPage={false}
        isFetchingNextPage={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        searchQuery=""
        selected="all"
        knownConversationIds={['conv-1']}
        folders={{}}
        assignments={{}}
        bulkEnabled={false}
        exportEnabled={false}
      />,
    );
    expect(screen.queryByRole('menuitem', { name: t('sidebar.exportPdf') })).toBeNull();
  });

  it('exposes Markdown, HTML, and PDF export commands in Quick Switch when enabled and a chat is open', () => {
    useUiStore.setState({ paletteOpen: true });
    render(<CommandPalette />);

    expect(screen.getByRole('option', { name: t('palette.exportMarkdown') })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: t('palette.exportHtml') })).toBeInTheDocument();
    const pdfOption = screen.getByRole('option', { name: t('palette.exportPdf') });
    expect(pdfOption).toBeInTheDocument();

    fireEvent.click(pdfOption);
    expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      format: 'pdf',
    });
  });

  it('omits Quick Switch export commands when settings.features.export is false or no chat is open', () => {
    seedDb(false);
    const { unmount } = render(<CommandPalette />);
    expect(screen.queryByRole('option', { name: t('palette.exportMarkdown') })).toBeNull();
    expect(screen.queryByRole('option', { name: t('palette.exportHtml') })).toBeNull();
    expect(screen.queryByRole('option', { name: t('palette.exportPdf') })).toBeNull();
    unmount();

    seedDb(true);
    mocks.conversationId = null;
    render(<CommandPalette />);
    expect(screen.queryByRole('option', { name: t('palette.exportMarkdown') })).toBeNull();
    expect(screen.queryByRole('option', { name: t('palette.exportPdf') })).toBeNull();
  });

  it('renders the right rail export menu when open and enabled, triggers PDF, and closes menu on Escape without closing rail', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    render(<RailApp host={host} />);

    const exportBtn = screen.getByRole('button', { name: t('rail.export') });
    expect(exportBtn).toBeInTheDocument();

    fireEvent.click(exportBtn);
    expect(screen.getByRole('menu', { name: t('rail.export') })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.exportMarkdown') })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.exportHtml') })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.exportPdf') })).toBeInTheDocument();

    // Escape closes only the export menu and does not close the rail.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: t('rail.export') })).toBeNull();
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Reopen and trigger PDF export.
    fireEvent.click(exportBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.exportPdf') }));
    await waitFor(() => {
      expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
        conversationId: 'conv-1',
        format: 'pdf',
      });
    });
  });

  it('hides the right rail export button when export is disabled or no conversation is open', () => {
    const host = document.createElement('div');
    document.body.append(host);

    seedDb(false);
    const { unmount } = render(<RailApp host={host} />);
    expect(screen.queryByRole('button', { name: t('rail.export') })).toBeNull();
    unmount();

    seedDb(true);
    mocks.conversationId = null;
    render(<RailApp host={host} />);
    expect(screen.queryByRole('button', { name: t('rail.export') })).toBeNull();
  });
});
