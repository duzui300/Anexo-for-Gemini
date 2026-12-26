import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnexoDb } from '../../src/data/schema';
import { createDefaultDb } from '../../src/data/defaults';
import type { ConversationPage } from '../../src/gemini/conversations';
import type { ConversationSummary } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  fetchSnapshot: vi.fn(),
  watchDb: vi.fn(),
  dispatchAndCommit: vi.fn(async () => ({})),
  forgetConversations: vi.fn(async () => [] as string[]),
  touchConversationActivity: vi.fn(async () => {}),
  getSidebarSnapshot: vi.fn(() => ({
    ids: [] as string[],
    signature: '',
    collapsed: false,
    hasSidebar: false,
  })),
  detectRemovedSidebarIds: vi.fn(() => [] as string[]),
  isNativeHistoryGrowing: vi.fn(() => false),
  resetHistoryReveal: vi.fn(),
  syncAccountEpoch: vi.fn(() => 0),
  noteHighlightsSync: vi.fn(),
  noteHighlightsRefresh: vi.fn(),
  noteHighlightsHasDetached: vi.fn(() => false),
  noteHighlightsSetTheme: vi.fn(),
  noteHighlightsDestroy: vi.fn(),
  listener: null as null | ((account: string, staleIds: readonly string[]) => void),
}));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { onMessage: { addListener: vi.fn(), removeListener: vi.fn() } } },
}));

vi.mock('../../src/data/repository', () => ({
  fetchDbSnapshot: mocks.fetchSnapshot,
  watchDb: mocks.watchDb,
}));

vi.mock('../../src/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

vi.mock('@/gemini/conversation-cache', () => ({
  forgetConversations: mocks.forgetConversations,
  touchConversationActivity: mocks.touchConversationActivity,
}));

vi.mock('@/gemini/conversations', () => ({
  GeminiApiError: class GeminiApiError extends Error {},
  deleteConversation: vi.fn(async () => {}),
  getConversation: vi.fn(async () => null),
  listConversationPage: vi.fn(async () => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 40,
    cursor: null,
  })),
  patchConversation: vi.fn(async () => {}),
  searchConversationPage: vi.fn(async () => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 0,
    cursor: null,
  })),
  detectRemovedSidebarIds: mocks.detectRemovedSidebarIds,
  getSidebarSnapshot: mocks.getSidebarSnapshot,
  isNativeHistoryGrowing: mocks.isNativeHistoryGrowing,
  resetHistoryReveal: mocks.resetHistoryReveal,
  syncAccountEpoch: mocks.syncAccountEpoch,
  setOnCompleteHistoryReconciled: (
    listener: ((account: string, staleIds: readonly string[]) => void) | null,
  ) => {
    mocks.listener = listener;
  },
}));

vi.mock('../../src/app/surface-host', () => ({
  createSurface: () => ({
    host: document.createElement('div'),
    shadow: {},
    root: document.createElement('div'),
    reactRoot: { render: vi.fn() },
    destroy: vi.fn(),
  }),
  applyTheme: vi.fn(),
}));

vi.mock('../../src/app/overlay/App', () => ({ OverlayApp: () => null }));
vi.mock('../../src/app/rail/App', () => ({ RailApp: () => null }));
vi.mock('../../src/app/sidebar/App', () => ({ SidebarApp: () => null }));
vi.mock('../../src/app/theme', () => ({
  resolveTheme: () => 'light',
  observeTheme: vi.fn(() => vi.fn()),
}));
vi.mock('../../src/app/note-highlights', () => ({
  createNoteHighlightController: () => ({
    sync: mocks.noteHighlightsSync,
    refresh: mocks.noteHighlightsRefresh,
    hasDetachedRanges: mocks.noteHighlightsHasDetached,
    setTheme: mocks.noteHighlightsSetTheme,
    destroy: mocks.noteHighlightsDestroy,
  }),
}));

import { boot } from '../../src/app/lifecycle';
import { conversationQueryClient } from '../../src/features/conversations/query-client';
import { conversationKeys } from '../../src/features/conversations/query-keys';

function summary(id: string): ConversationSummary {
  return {
    id,
    title: id,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

function page(ids: string[]): ConversationPage {
  return { items: ids.map(summary), total: ids.length, offset: 0, limit: 40, cursor: null };
}

function cachedIds(account: string): string[] {
  const data = conversationQueryClient.getQueryData<{
    pages: ConversationPage[];
    pageParams: unknown[];
  }>(conversationKeys.indexFor(account));
  return data?.pages.flatMap((item) => item.items.map((conversation) => conversation.id)) ?? [];
}

describe('lifecycle complete-history reconciliation', () => {
  beforeEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
    mocks.listener = null;
    mocks.fetchSnapshot.mockReset();
    mocks.watchDb.mockReset();
    mocks.watchDb.mockReturnValue(vi.fn());
    mocks.dispatchAndCommit.mockClear();
    mocks.forgetConversations.mockClear();
    mocks.touchConversationActivity.mockClear();
    mocks.detectRemovedSidebarIds.mockClear();
    mocks.detectRemovedSidebarIds.mockReturnValue([]);
    mocks.isNativeHistoryGrowing.mockReset();
    mocks.isNativeHistoryGrowing.mockReturnValue(false);
    mocks.resetHistoryReveal.mockClear();
    mocks.syncAccountEpoch.mockClear();
    mocks.noteHighlightsSync.mockClear();
    mocks.noteHighlightsRefresh.mockClear();
    mocks.noteHighlightsHasDetached.mockReset();
    mocks.noteHighlightsHasDetached.mockReturnValue(false);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: [],
      signature: '',
      collapsed: false,
      hasSidebar: false,
    });
  });

  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  it('unfiles and uncaches only the stale ids reported for that account', async () => {
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    db.conversationFolders = { assignedA: 'folder-1', assignedB: 'folder-1' };
    mocks.fetchSnapshot.mockResolvedValue(db);
    conversationQueryClient.setQueryData(conversationKeys.indexFor('u/0'), {
      pages: [page(['assignedA', 'assignedB'])],
      pageParams: [null],
    });
    conversationQueryClient.setQueryData(conversationKeys.detail('assignedA'), {
      id: 'assignedA',
      title: 'assignedA',
      messages: [],
      createTime: null,
      updateTime: null,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));

    mocks.listener!('u/0', ['assignedA']);
    await vi.waitFor(() => expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(1));

    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'assignedA',
      folderId: null,
    });
    expect(cachedIds('u/0')).toEqual(['assignedB']);
    expect(
      conversationQueryClient.getQueryData(conversationKeys.detail('assignedA')),
    ).toBeUndefined();
    expect(db.conversationFolders).toHaveProperty('assignedB');

    // A later complete history for the other account unfiles only that account's stale ids.
    mocks.listener!('u/1', ['assignedB']);
    await vi.waitFor(() => expect(mocks.dispatchAndCommit).toHaveBeenCalledTimes(2));
    expect(mocks.dispatchAndCommit).toHaveBeenLastCalledWith({
      kind: 'conversation/move',
      conversationId: 'assignedB',
      folderId: null,
    });
  });

  it('does not diff sidebar removals across an account switch', async () => {
    history.replaceState({}, '', '/u/0/app/current');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['account-a'],
      signature: 'account-a:a',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    // Let the observer establish the account A baseline.
    await new Promise((resolve) => setTimeout(resolve, 500));
    mocks.detectRemovedSidebarIds.mockClear();
    const invalidate = vi.spyOn(conversationQueryClient, 'invalidateQueries');

    // Switch accounts; the DOM still holds the previous baseline for one tick.
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['account-b'],
      signature: 'account-b:b',
      collapsed: false,
      hasSidebar: true,
    });
    history.replaceState({}, '', '/u/1/app/other');
    document.body.appendChild(document.createElement('div'));

    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(mocks.detectRemovedSidebarIds).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.index });

    // The next tick starts a fresh baseline from the new account's sidebar.
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(mocks.detectRemovedSidebarIds).toHaveBeenCalledWith([], ['account-b'], false);
    invalidate.mockRestore();
  });

  it('skips removal diffs and preserves the baseline while native history is growing', async () => {
    history.replaceState({}, '', '/u/0/app/current');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['a', 'b', 'c'],
      signature: 'a:a|b:b|c:c',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    mocks.detectRemovedSidebarIds.mockClear();

    // Simulate active history paging where the sidebar momentarily shows fewer rows.
    mocks.isNativeHistoryGrowing.mockReturnValue(true);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['a'],
      signature: 'a:a',
      collapsed: false,
      hasSidebar: true,
    });
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(mocks.detectRemovedSidebarIds).not.toHaveBeenCalled();

    // Once paging finishes, the diff runs against the preserved pre-paging baseline.
    mocks.isNativeHistoryGrowing.mockReturnValue(false);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['a', 'c'],
      signature: 'a:a|c:c',
      collapsed: false,
      hasSidebar: true,
    });
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(mocks.detectRemovedSidebarIds).toHaveBeenCalledWith(['a', 'b', 'c'], ['a', 'c'], false);
  });

  it('evicts cached rows on single-pass DOM removal diffs without unfiling folders', async () => {
    history.replaceState({}, '', '/u/0/app/current');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    db.conversationFolders = { assignedA: 'folder-1', assignedB: 'folder-1' };
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['assignedA', 'assignedB'],
      signature: 'assignedA:a|assignedB:b',
      collapsed: false,
      hasSidebar: true,
    });
    conversationQueryClient.setQueryData(conversationKeys.indexFor('u/0'), {
      pages: [page(['assignedA', 'assignedB'])],
      pageParams: [null],
    });
    conversationQueryClient.setQueryData(conversationKeys.detail('assignedA'), {
      id: 'assignedA',
      title: 'assignedA',
      messages: [],
      createTime: null,
      updateTime: null,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    mocks.detectRemovedSidebarIds.mockClear();

    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['assignedB'],
      signature: 'assignedB:b',
      collapsed: false,
      hasSidebar: true,
    });
    mocks.detectRemovedSidebarIds.mockReturnValueOnce(['assignedA']);
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(mocks.forgetConversations).toHaveBeenCalledWith(['assignedA'], 'u/0');
    expect(cachedIds('u/0')).toEqual(['assignedB']);
    expect(
      conversationQueryClient.getQueryData(conversationKeys.detail('assignedA')),
    ).toBeUndefined();
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();
    expect(db.conversationFolders).toEqual({ assignedA: 'folder-1', assignedB: 'folder-1' });
  });

  it('observes data-conversation-id and class attribute mutations', async () => {
    document.body.innerHTML =
      '<bard-sidenav><div class="conversation" data-conversation-id="c_initial"></div></bard-sidenav>';
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['initial'],
      signature: 'initial:Initial',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    mocks.detectRemovedSidebarIds.mockClear();

    const row = document.querySelector('.conversation')!;
    row.setAttribute('data-conversation-id', 'c_latebound');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mocks.detectRemovedSidebarIds).toHaveBeenCalledTimes(1);

    mocks.detectRemovedSidebarIds.mockClear();
    const sidenav = document.querySelector('bard-sidenav')!;
    sidenav.classList.add('collapsed');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mocks.detectRemovedSidebarIds).toHaveBeenCalledTimes(1);
  });

  it('resets baselines, calls resetHistoryReveal, and cancels active index/search queries immediately on onLocationChange', async () => {
    history.replaceState({}, '', '/u/0/app/current');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['account-a'],
      signature: 'account-a:a',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    mocks.resetHistoryReveal.mockClear();
    mocks.syncAccountEpoch.mockClear();

    const cancelSpy = vi.spyOn(conversationQueryClient, 'cancelQueries');
    let indexAborted = false;
    let searchAborted = false;

    const indexFetch = conversationQueryClient
      .fetchInfiniteQuery({
        queryKey: conversationKeys.indexFor('u/0'),
        initialPageParam: null as string | null,
        queryFn: ({ signal }) =>
          new Promise<ConversationPage>((resolve) => {
            signal.addEventListener('abort', () => {
              indexAborted = true;
              resolve(page([]));
            });
          }),
      })
      .catch(() => {});
    const searchFetch = conversationQueryClient
      .fetchInfiniteQuery({
        queryKey: conversationKeys.searchFor('u/0', 'hello'),
        initialPageParam: null as string | null,
        queryFn: ({ signal }) =>
          new Promise<ConversationPage>((resolve) => {
            signal.addEventListener('abort', () => {
              searchAborted = true;
              resolve(page([]));
            });
          }),
      })
      .catch(() => {});

    // Swap snapshot to account-b and fire location change synchronously (no 400ms wait).
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['account-b'],
      signature: 'account-b:b',
      collapsed: false,
      hasSidebar: true,
    });
    history.replaceState({}, '', '/u/1/app/other');
    window.dispatchEvent(new Event('wxt:locationchange'));

    expect(mocks.resetHistoryReveal).toHaveBeenCalledTimes(1);
    expect(mocks.syncAccountEpoch).toHaveBeenCalledWith('u/1', ['account-a']);
    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: conversationKeys.index });
    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: conversationKeys.searchPrefix });
    expect(indexAborted).toBe(true);
    expect(searchAborted).toBe(true);

    await Promise.all([indexFetch, searchFetch]);
    cancelSpy.mockRestore();
  });

  it('defers post-switch index invalidation while sidebar rows still match the previous account baseline', async () => {
    history.replaceState({}, '', '/u/0/app/current');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['a1', 'a2'],
      signature: 'a1:A1|a2:A2',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    const invalidate = vi.spyOn(conversationQueryClient, 'invalidateQueries');

    // URL changes to u/1 while bard-sidenav still renders u/0's rows.
    history.replaceState({}, '', '/u/1/app/next');
    window.dispatchEvent(new Event('wxt:locationchange'));

    expect(mocks.resetHistoryReveal).toHaveBeenCalledTimes(1);
    expect(invalidate).not.toHaveBeenCalled();

    // DOM mutation while rows STILL match previous account baseline keeps index invalidation deferred,
    // while immediately invalidating the active conversation detail and syncing note highlights.
    mocks.noteHighlightsSync.mockClear();
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: conversationKeys.index });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.detail('next') });
    expect(mocks.noteHighlightsSync).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'next' }),
    );

    // Once Gemini swaps sidebar rows to u/1's chats, index invalidation fires.
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['b1'],
      signature: 'b1:B1',
      collapsed: false,
      hasSidebar: true,
    });
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.index });
    invalidate.mockRestore();
  });

  it('does not trigger account-switch teardown or deferral when navigating between /app and /u/0/app', async () => {
    history.replaceState({}, '', '/app/chat1');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['chat1', 'chat2'],
      signature: 'chat1:Chat 1|chat2:Chat 2',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    mocks.resetHistoryReveal.mockClear();
    mocks.syncAccountEpoch.mockClear();
    const cancelSpy = vi.spyOn(conversationQueryClient, 'cancelQueries');

    history.replaceState({}, '', '/u/0/app/chat1');
    window.dispatchEvent(new Event('wxt:locationchange'));

    expect(mocks.resetHistoryReveal).not.toHaveBeenCalled();
    expect(mocks.syncAccountEpoch).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();

    history.replaceState({}, '', '/app/chat2');
    window.dispatchEvent(new Event('wxt:locationchange'));

    expect(mocks.resetHistoryReveal).not.toHaveBeenCalled();
    expect(mocks.syncAccountEpoch).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
    cancelSpy.mockRestore();
  });

  it('invalidates conversationKeys.detail and syncs note highlights on first post-switch mutation while skipNextSidebarDiff is active', async () => {
    history.replaceState({}, '', '/u/0/app/oldchat');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['oldchat'],
      signature: 'oldchat:Old',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
    const invalidate = vi.spyOn(conversationQueryClient, 'invalidateQueries');

    // Switch to u/1 with already-swapped sidebar rows so deferredSwitchBaseline is null
    // and skipNextSidebarDiff is true.
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['newchat'],
      signature: 'newchat:New',
      collapsed: false,
      hasSidebar: true,
    });
    history.replaceState({}, '', '/u/1/app/newchat');
    window.dispatchEvent(new Event('wxt:locationchange'));
    invalidate.mockClear();
    mocks.noteHighlightsSync.mockClear();
    mocks.detectRemovedSidebarIds.mockClear();

    // First post-switch DOM mutation renders the new transcript.
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.detail('newchat') });
    expect(mocks.noteHighlightsSync).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'newchat' }),
    );
    // Sidebar removal diffing is still skipped on this first post-switch tick.
    expect(mocks.detectRemovedSidebarIds).not.toHaveBeenCalled();
    invalidate.mockRestore();
  });

  it('expires deferredSwitchBaseline automatically after timeout when sidebar IDs stay unchanged', async () => {
    vi.useFakeTimers();
    try {
      history.replaceState({}, '', '/u/0/app/current');
      const db: AnexoDb = createDefaultDb(1000);
      db.revision = 10;
      mocks.fetchSnapshot.mockResolvedValue(db);
      mocks.getSidebarSnapshot.mockReturnValue({
        ids: ['same1', 'same2'],
        signature: 'same1:S1|same2:S2',
        collapsed: false,
        hasSidebar: true,
      });

      await boot();
      expect(mocks.listener).toBeTypeOf('function');
      const invalidate = vi.spyOn(conversationQueryClient, 'invalidateQueries');

      // Switch to u/1 while sidebar IDs remain unchanged.
      history.replaceState({}, '', '/u/1/app/next');
      window.dispatchEvent(new Event('wxt:locationchange'));
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: conversationKeys.index });

      // Still deferred before the 5s wall-clock TTL.
      await vi.advanceTimersByTimeAsync(4_999);
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: conversationKeys.index });

      // Once the wall-clock TTL expires, deferral clears and index invalidation fires automatically.
      await vi.advanceTimersByTimeAsync(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.index });
      invalidate.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('touches activity only for the active conversation on navigation and transcript updates, ignoring passive sidebar mutations', async () => {
    history.replaceState({}, '', '/u/0/app/chat-a');
    const db: AnexoDb = createDefaultDb(1000);
    db.revision = 10;
    mocks.fetchSnapshot.mockResolvedValue(db);
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['chat-a', 'chat-b'],
      signature: 'chat-a:A|chat-b:B',
      collapsed: false,
      hasSidebar: true,
    });

    await boot();
    await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));

    // Booting on /u/0/app/chat-a touches chat-a once.
    expect(mocks.touchConversationActivity).toHaveBeenCalledTimes(1);
    expect(mocks.touchConversationActivity).toHaveBeenCalledWith('chat-a', {
      account: 'u/0',
      routeKind: 'app',
      gemId: undefined,
    });
    mocks.touchConversationActivity.mockClear();

    // Passive sidebar growth without transcript change must NOT touch any conversation.
    mocks.getSidebarSnapshot.mockReturnValue({
      ids: ['chat-a', 'chat-b', 'chat-c'],
      signature: 'chat-a:A|chat-b:B|chat-c:C',
      collapsed: false,
      hasSidebar: true,
    });
    document.body.appendChild(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mocks.touchConversationActivity).not.toHaveBeenCalled();

    // Streaming a new message into the active transcript touches only chat-a.
    const message = document.createElement('model-response');
    message.textContent = 'Hello from Gemini';
    document.body.appendChild(message);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mocks.touchConversationActivity).toHaveBeenCalledTimes(1);
    expect(mocks.touchConversationActivity).toHaveBeenCalledWith('chat-a', {
      account: 'u/0',
      routeKind: 'app',
      gemId: undefined,
    });
    mocks.touchConversationActivity.mockClear();

    // Navigating to a different conversation touches only the newly opened chat.
    history.replaceState({}, '', '/u/0/gem/gem-7/chat-b');
    window.dispatchEvent(new Event('wxt:locationchange'));
    expect(mocks.touchConversationActivity).toHaveBeenCalledTimes(1);
    expect(mocks.touchConversationActivity).toHaveBeenCalledWith('chat-b', {
      account: 'u/0',
      routeKind: 'gem',
      gemId: 'gem-7',
    });
  });
});
