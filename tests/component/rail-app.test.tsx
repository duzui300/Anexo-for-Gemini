import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import type { Settings, UiSettings } from '@/data/schema';
import type { ConversationDetail } from '@/types/conversation';
import type { PendingJumpPayload } from '@/types/messages';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-1' as string | null,
  detail: null as ConversationDetail | null,
  useConversationDetail: vi.fn(),
  updateSettings: vi.fn(async (_patch: { ui?: Partial<UiSettings> }) => undefined),
  dispatchAndCommit: vi.fn(async (_command?: DbCommand) => ({})),
  jumpToMessage: vi.fn(async () => true),
  peekPendingJump: vi.fn(async (): Promise<PendingJumpPayload | null> => null),
  takePendingJump: vi.fn(
    async (_conversationId: string): Promise<PendingJumpPayload | null> => null,
  ),
  clearPendingJump: vi.fn(async () => undefined),
  exportOpenConversation: vi.fn(async () => ({ ok: true, format: 'md' })),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: (id: string | null, enabled?: boolean) => {
    mocks.useConversationDetail(id, enabled);
    return {
      data: mocks.detail,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: mocks.jumpToMessage,
}));

vi.mock('@/app/rail/pending-jump', () => ({
  peekPendingJump: mocks.peekPendingJump,
  takePendingJump: mocks.takePendingJump,
  clearPendingJump: mocks.clearPendingJump,
}));

vi.mock('@/features/export/open-chat-export', () => ({
  exportOpenConversation: mocks.exportOpenConversation,
}));

import { RailApp } from '@/app/rail/App';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useSideChatStore } from '@/stores/sidechat-store';
import { useUiStore } from '@/stores/ui-store';
import { dispatchTrustedEvent, dispatchTrustedKeyDown } from './helpers';

function seedRail(
  ui: Partial<UiSettings> = {},
  features: Partial<Settings['features']> = {},
): void {
  const db = createDefaultDb(1_000);
  db.settings.features = {
    ...db.settings.features,
    rightRail: true,
    minimap: true,
    bookmarks: true,
    notes: true,
    followUps: 'heuristic',
    export: true,
    ...features,
  };
  db.settings.ui = { ...db.settings.ui, ...ui };
  useDbStore.setState({ db, hydrated: true, error: null });
}

function dispatchPointerDown(target: EventTarget, button = 0, trusted = true): void {
  const event = new Event('pointerdown', { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(event, 'button', { value: button });
  if (trusted) {
    dispatchTrustedEvent(target, event);
    return;
  }
  act(() => {
    target.dispatchEvent(event);
  });
}

beforeEach(() => {
  mocks.conversationId = 'conv-1';
  mocks.detail = {
    id: 'conv-1',
    title: 'Active Conversation',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'm1', role: 'user', text: 'Question 1', hasCode: false, createTime: null },
      { id: 'm2', role: 'assistant', text: 'Answer 1', hasCode: false, createTime: null },
    ],
  };
  mocks.useConversationDetail.mockClear();
  mocks.jumpToMessage.mockClear();
  mocks.peekPendingJump.mockReset();
  mocks.peekPendingJump.mockResolvedValue(null);
  mocks.takePendingJump.mockReset();
  mocks.takePendingJump.mockResolvedValue(null);
  mocks.clearPendingJump.mockReset();
  mocks.clearPendingJump.mockResolvedValue(undefined);
  mocks.dispatchAndCommit.mockClear();
  mocks.exportOpenConversation.mockReset();
  mocks.exportOpenConversation.mockResolvedValue({ ok: true, format: 'md' });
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
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('RailApp shell behavior', () => {
  it('updates host width, data-open, and display across open, closed, and disabled rightRail states', () => {
    const host = document.createElement('div');
    document.body.append(host);

    seedRail({ railOpen: true, railWidth: 360, railTab: 'minimap' }, { rightRail: true });
    const { rerender } = render(<RailApp host={host} />);

    expect(host.style.width).toBe('360px');
    expect(host.dataset.open).toBe('true');
    expect(host.style.display).toBe('');
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();

    act(() => {
      seedRail({ railOpen: false, railWidth: 360, railTab: 'minimap' }, { rightRail: true });
    });
    rerender(<RailApp host={host} />);

    expect(host.style.width).toBe('44px');
    expect(host.dataset.open).toBe('false');
    expect(host.style.display).toBe('');
    expect(screen.queryByRole('tabpanel')).toBeNull();

    act(() => {
      seedRail({ railOpen: false, railWidth: 360, railTab: 'minimap' }, { rightRail: false });
    });
    rerender(<RailApp host={host} />);

    expect(host.style.display).toBe('none');
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('filters tabs by feature flags and falls back to the first available tab when railTab is disabled', () => {
    const host = document.createElement('div');
    document.body.append(host);

    seedRail(
      { railOpen: true, railTab: 'minimap' },
      { minimap: false, bookmarks: false, notes: true, followUps: 'off' },
    );
    render(<RailApp host={host} />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual([
      t('rail.notes'),
      t('rail.sideChat'),
    ]);
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('data-tab', 'notes');
  });

  it('switches tabs, toggles open/closed via updateSettings, and opens Command Center from the footer', () => {
    const host = document.createElement('div');
    document.body.append(host);

    seedRail({ railOpen: false, railTab: 'minimap' });
    render(<RailApp host={host} />);

    // Clicking a different tab while closed opens it
    fireEvent.click(screen.getByRole('tab', { name: t('rail.bookmarks') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'bookmarks', railOpen: true },
    });

    // Clicking the currently active open tab closes the rail
    fireEvent.click(screen.getByRole('tab', { name: t('rail.bookmarks') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'bookmarks', railOpen: false },
    });

    // Clicking the closed active tab opens it again
    fireEvent.click(screen.getByRole('tab', { name: t('rail.bookmarks') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'bookmarks', railOpen: true },
    });

    // Footer settings button opens Command Center
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: t('overlay.openSettings') }));
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
  });

  it('dismisses on capture-phase outside left pointerdown while ignoring host, selection actions, and non-left clicks', () => {
    const host = document.createElement('div');
    const hostChild = document.createElement('button');
    host.append(hostChild);

    const selectionActions = document.createElement('div');
    selectionActions.className = 'ax-selection-actions';
    const selectionBtn = document.createElement('button');
    selectionActions.append(selectionBtn);

    const outside = document.createElement('div');
    document.body.append(host, selectionActions, outside);

    seedRail({ railOpen: true, railTab: 'minimap' });
    render(<RailApp host={host} />);

    // Non-left button (right-click) outside is ignored
    dispatchPointerDown(outside, 2);
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Pointerdown inside host is ignored
    dispatchPointerDown(hostChild, 0);
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Pointerdown inside .ax-selection-actions is ignored
    dispatchPointerDown(selectionBtn, 0);
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Untrusted synthetic left pointerdown outside is ignored
    dispatchPointerDown(outside, 0, false);
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Left pointerdown outside closes the rail
    dispatchPointerDown(outside, 0);
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });
  });

  it('gates useConversationDetail until async pending-jump peek resolves, then consumes and jumps', async () => {
    const host = document.createElement('div');
    document.body.append(host);

    const pendingJump: PendingJumpPayload = {
      conversationId: 'conv-1',
      messageId: 'm2',
      messageIndex: 1,
      preview: 'Answer 1',
      role: 'assistant',
    };

    let resolvePeek!: (value: PendingJumpPayload | null) => void;
    mocks.peekPendingJump.mockImplementationOnce(
      () =>
        new Promise<PendingJumpPayload | null>((resolve) => {
          resolvePeek = resolve;
        }),
    );
    mocks.takePendingJump.mockResolvedValueOnce(pendingJump);

    seedRail({ railOpen: false, railTab: 'minimap' });
    render(<RailApp host={host} />);

    // Before peek resolves, detail fetching remains gated while rail is closed.
    expect(mocks.useConversationDetail).toHaveBeenCalledWith('conv-1', false);
    expect(mocks.jumpToMessage).not.toHaveBeenCalled();

    await act(async () => {
      resolvePeek(pendingJump);
    });

    // Even when railOpen is false, matching pending jump enables conversation detail fetching.
    await waitFor(() => {
      expect(mocks.useConversationDetail).toHaveBeenCalledWith('conv-1', true);
    });

    await waitFor(() => {
      expect(mocks.takePendingJump).toHaveBeenCalledWith('conv-1');
      expect(mocks.jumpToMessage).toHaveBeenCalledWith({
        messageId: 'm2',
        index: 1,
        total: 2,
        preview: 'Answer 1',
        role: 'assistant',
      });
    });
  });

  it('clears mismatched pending jump once another conversation loads without fetching details', async () => {
    const host = document.createElement('div');
    document.body.append(host);

    mocks.peekPendingJump.mockResolvedValueOnce({
      conversationId: 'conv-other',
      messageId: 'm9',
      messageIndex: 4,
      preview: 'Other chat',
      role: 'user',
    });

    seedRail({ railOpen: false, railTab: 'minimap' });
    render(<RailApp host={host} />);

    await waitFor(() => {
      expect(mocks.clearPendingJump).toHaveBeenCalledTimes(1);
    });

    expect(mocks.useConversationDetail).toHaveBeenCalledWith('conv-1', false);
    expect(mocks.useConversationDetail).not.toHaveBeenCalledWith('conv-1', true);
    expect(mocks.takePendingJump).not.toHaveBeenCalled();
    expect(mocks.jumpToMessage).not.toHaveBeenCalled();
  });

  it('exports Markdown and HTML from the rail export menu and closes menu on outside click', async () => {
    const host = document.createElement('div');
    document.body.append(host);

    seedRail({ railOpen: true, railTab: 'minimap' }, { export: true });
    render(<RailApp host={host} />);

    const exportBtn = screen.getByRole('button', { name: t('rail.export') });
    fireEvent.click(exportBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.exportMarkdown') }));

    await waitFor(() => {
      expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
        conversationId: 'conv-1',
        format: 'md',
      });
    });

    fireEvent.click(exportBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.exportHtml') }));

    await waitFor(() => {
      expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
        conversationId: 'conv-1',
        format: 'html',
      });
    });

    // Open menu again and click inside rail header (outside .ax-rail__export-wrap) to close only menu
    fireEvent.click(exportBtn);
    expect(screen.getByRole('menu', { name: t('rail.export') })).toBeInTheDocument();
    const titleEl = screen.getByText(t('rail.minimap'));
    dispatchPointerDown(titleEl, 0);
    expect(screen.queryByRole('menu', { name: t('rail.export') })).toBeNull();
  });

  it('keeps Escape dismissal working after unmounting controls in Notes, Bookmarks, and Side Chat panels', async () => {
    mocks.dispatchAndCommit.mockImplementation(async (command?: DbCommand) => {
      if (command) {
        const current = useDbStore.getState().db;
        useDbStore.setState({ db: applyCommand(current, command) });
      }
      return {};
    });

    const host = document.createElement('div');
    document.body.append(host);

    // 1) NotesPanel: canceling draft composer restores focus inside rail so Escape closes rail
    seedRail({ railOpen: true, railTab: 'notes' });
    const dbWithNote = useDbStore.getState().db;
    dbWithNote.notes.n1 = {
      id: 'n1',
      conversationId: 'conv-1',
      messageId: 'm1',
      messageIndex: 0,
      role: 'user',
      anchorText: 'Question 1',
      text: 'Existing rail note',
      conversationTitle: 'Active Conversation',
      createdAt: 100,
      updatedAt: 200,
      orphaned: false,
    };
    useDbStore.setState({ db: { ...dbWithNote } });

    render(<RailApp host={host} />);

    fireEvent.click(screen.getByRole('button', { name: t('rail.addNote') }));
    const cancelDraftBtn = screen.getByRole('button', { name: t('common.cancel') });
    cancelDraftBtn.focus();
    fireEvent.click(cancelDraftBtn);

    // Untrusted Escape does not close rail
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    dispatchTrustedKeyDown(document.activeElement!, { key: 'Escape' });
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({ ui: { railOpen: false } });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: t('rail.notes') }));

    // 2) BookmarksPanel: deleting the last bookmark restores focus inside rail so Escape closes rail
    act(() => {
      const db = useDbStore.getState().db;
      db.bookmarks.b1 = {
        id: 'b1',
        conversationId: 'conv-1',
        messageId: 'm2',
        messageIndex: 1,
        role: 'assistant',
        preview: 'Answer 1',
        conversationTitle: 'Active Conversation',
        createdAt: 200,
      };
      useDbStore.setState({
        db: {
          ...db,
          settings: {
            ...db.settings,
            ui: { ...db.settings.ui, railOpen: true, railTab: 'bookmarks' },
          },
        },
      });
    });

    const deleteBookmarkBtn = screen.getByRole('button', { name: t('common.delete') });
    deleteBookmarkBtn.focus();
    fireEvent.click(deleteBookmarkBtn);
    await waitFor(() => {
      expect(screen.queryByText('Answer 1')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: t('rail.bookmarksFilter') }),
      );
    });

    dispatchTrustedKeyDown(document.activeElement!, { key: 'Escape' });
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({ ui: { railOpen: false } });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: t('rail.bookmarks') }));

    // 3) SideChatPanel: clicking Clear restores focus to textarea so Escape closes rail
    act(() => {
      const db = useDbStore.getState().db;
      useDbStore.setState({
        db: {
          ...db,
          settings: {
            ...db.settings,
            ai: { ...db.settings.ai, enabled: true },
            ui: { ...db.settings.ui, railOpen: true, railTab: 'sideChat' },
          },
        },
      });
      useSideChatStore.setState({
        conversationId: 'conv-1',
        messages: [{ role: 'user', content: 'Hello side chat' }],
      });
    });

    const clearChatBtn = screen.getByRole('button', { name: t('sidechat.clear') });
    clearChatBtn.focus();
    fireEvent.click(clearChatBtn);
    expect(document.activeElement).toBe(screen.getByLabelText(t('sidechat.placeholder')));

    dispatchTrustedKeyDown(document.activeElement!, { key: 'Escape' });
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({ ui: { railOpen: false } });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: t('rail.sideChat') }));

    useSideChatStore.setState({ conversationId: null, messages: [] });
  });
});
