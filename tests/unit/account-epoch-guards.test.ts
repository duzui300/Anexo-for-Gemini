import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  return {
    store,
    local: {
      get: vi.fn(async (key?: string | string[] | null) => {
        if (typeof key === 'string') {
          return key in store ? { [key]: structuredClone(store[key]) } : {};
        }
        return structuredClone(store);
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) store[key] = structuredClone(value);
      }),
      remove: vi.fn(async (key: string | string[]) => {
        for (const item of Array.isArray(key) ? key : [key]) delete store[item];
      }),
    },
  };
});

vi.mock('wxt/browser', () => ({
  browser: { storage: { local: mockState.local } },
}));

import * as conversationCache from '../../src/gemini/conversation-cache';
import {
  getAccountEpoch,
  listConversationPage,
  resetHistoryReveal,
  searchConversationPage,
  setOnCompleteHistoryReconciled,
  syncAccountEpoch,
} from '../../src/gemini/conversations';
import { conversationIndexQueryOptions } from '../../src/features/conversations/hooks';

const CACHE_KEY = 'anexo:gemini-conversation-cache';

function setPath(path: string): void {
  history.replaceState({}, '', path);
}

function renderExpandedSidebar(rows: Array<{ id: string; title: string }>): void {
  document.body.innerHTML = `
    <bard-sidenav>
      <div class="chat-history">
        ${rows
          .map(
            (row) => `
          <div class="conversation" jslog='["c_${row.id}"]'>
            <span class="conversation-title">${row.title}</span>
          </div>`,
          )
          .join('')}
      </div>
    </bard-sidenav>
  `;
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
  sidebar.getBoundingClientRect = () =>
    ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;
}

function renderCollapsedSidebar(options: { onExpand?: (sidebar: HTMLElement) => void }): {
  expandBtn: HTMLButtonElement;
  collapseBtn: HTMLButtonElement;
  sidebar: HTMLElement;
} {
  document.body.innerHTML = `
    <button class="expand-toggle" aria-expanded="false">Expand</button>
    <button class="collapse-toggle" aria-expanded="true" style="display:none">Collapse</button>
    <bard-sidenav class="collapsed"></bard-sidenav>
  `;
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
  const expandBtn = document.querySelector<HTMLButtonElement>('.expand-toggle')!;
  const collapseBtn = document.querySelector<HTMLButtonElement>('.collapse-toggle')!;

  const visibleRect = { width: 40, height: 40, x: 10, y: 10, top: 10, left: 10 } as DOMRect;
  const hiddenRect = { width: 0, height: 0, x: 0, y: 0, top: 0, left: 0 } as DOMRect;

  let expanded = false;
  sidebar.getBoundingClientRect = () =>
    ({ width: expanded ? 280 : 52, height: 600, top: 0, left: 0 }) as DOMRect;
  expandBtn.getBoundingClientRect = () => (expanded ? hiddenRect : visibleRect);
  collapseBtn.getBoundingClientRect = () => (expanded ? visibleRect : hiddenRect);

  expandBtn.addEventListener('click', () => {
    expanded = true;
    sidebar.classList.remove('collapsed');
    options.onExpand?.(sidebar);
  });
  collapseBtn.addEventListener('click', () => {
    expanded = false;
    sidebar.classList.add('collapsed');
  });

  return { expandBtn, collapseBtn, sidebar };
}

function renderScrollableSidebar(rows: Array<{ id: string; title: string }>): HTMLElement {
  document.body.innerHTML = `
    <bard-sidenav>
      <div class="chat-history">
        ${rows
          .map(
            (row) => `
          <div class="conversation" jslog='["c_${row.id}"]'>
            <span class="conversation-title">${row.title}</span>
          </div>`,
          )
          .join('')}
      </div>
      <infinite-scroller></infinite-scroller>
    </bard-sidenav>
  `;
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
  sidebar.getBoundingClientRect = () =>
    ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;
  const scroller = document.querySelector<HTMLElement>('infinite-scroller')!;
  Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
  return scroller;
}

beforeEach(async () => {
  for (const key of Object.keys(mockState.store)) delete mockState.store[key];
  await conversationCache.clearConversationCache();
  setOnCompleteHistoryReconciled(null);
  resetHistoryReveal();
  setPath('/u/0/app');
  syncAccountEpoch('u/0');
});

afterEach(async () => {
  setOnCompleteHistoryReconciled(null);
  resetHistoryReveal();
  document.body.innerHTML = '';
  setPath('/');
  await conversationCache.clearConversationCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('monotonic account epoch', () => {
  it('increments monotonically across account switches including round trips', () => {
    const start = getAccountEpoch();
    setPath('/u/1/app');
    const afterB = getAccountEpoch();
    expect(afterB).toBe(start + 1);

    // Calling again on the same account does not increment.
    expect(getAccountEpoch()).toBe(afterB);

    // Returning to u/0 still increments the epoch monotonically.
    setPath('/u/0/app');
    const afterReturn = getAccountEpoch();
    expect(afterReturn).toBe(afterB + 1);
  });
});

describe('mid-flight account switches in listConversationPage and searchConversationPage', () => {
  it('skips rememberConversations, retainConversations, and reconciliation when account switches during collectLiveSummaries', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    const retainSpy = vi.spyOn(conversationCache, 'retainConversations');
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    renderCollapsedSidebar({
      onExpand: (sidebar) => {
        window.setTimeout(() => {
          // Account switches mid-flight before rows finish appearing.
          setPath('/u/1/app');
          sidebar.innerHTML = `
            <div class="conversation" jslog='["c_bbbbbbbbbbbbbbbb"]'>
              <span class="conversation-title">Account B chat</span>
            </div>`;
        }, 100);
      },
    });

    const pending = listConversationPage({ account: 'u/0' });
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(page.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(retainSpy).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('bbbbbbbbbbbbbbbb')).toBeUndefined();
  });

  it('skips cache writes and reconciliation when account switches during loadOlderHistory', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    mockState.store[CACHE_KEY] = {
      a_existing: { id: 'a_existing', title: 'Existing A', lastSeen: now - 1000, account: 'u/0' },
      a_stale: { id: 'a_stale', title: 'Stale A', lastSeen: now - 2000, account: 'u/0' },
    };
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    const retainSpy = vi.spyOn(conversationCache, 'retainConversations');
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    renderScrollableSidebar([{ id: 'a_existing', title: 'Existing A' }]);

    const pending = listConversationPage({ cursor: 'a_existing', account: 'u/0' });
    await vi.advanceTimersByTimeAsync(100);
    // Switch accounts mid-scroll and swap the sidebar to account B's rows.
    setPath('/u/1/app');
    renderExpandedSidebar([{ id: 'b_live', title: 'Live B' }]);

    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(page.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(retainSpy).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    // Account A's cached row was NOT pruned and Account B's row was NOT tagged as u/0.
    expect(await conversationCache.cachedConversationAccount('a_stale')).toBe('u/0');
    expect(await conversationCache.cachedConversationAccount('b_live')).toBeUndefined();
  });

  it('skips rememberConversations when account switches during searchConversationPage', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');

    renderCollapsedSidebar({
      onExpand: (sidebar) => {
        window.setTimeout(() => {
          setPath('/u/1/app');
          sidebar.innerHTML = `
            <div class="conversation" jslog='["c_secretb"]'>
              <span class="conversation-title">Secret B chat</span>
            </div>`;
        }, 100);
      },
    });

    const pending = searchConversationPage('secret', null, { account: 'u/0' });
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(page.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('secretb')).toBeUndefined();
  });

  it('skips cache writes when aborted via AbortSignal or invalidated by A -> B -> A epoch bump', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    const retainSpy = vi.spyOn(conversationCache, 'retainConversations');
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    // 1) Aborted via AbortSignal mid-flight.
    const controller = new AbortController();
    renderCollapsedSidebar({});
    const abortedRead = listConversationPage({ account: 'u/0', signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    expect((await abortedRead).items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(retainSpy).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();

    // 2) Round-trip A -> B -> A mid-flight bumps the monotonic epoch even though currentAccountKey() is u/0 again.
    resetHistoryReveal();
    renderCollapsedSidebar({
      onExpand: (sidebar) => {
        window.setTimeout(() => {
          syncAccountEpoch('u/1');
          syncAccountEpoch('u/0');
          sidebar.innerHTML = `
            <div class="conversation" jslog='["c_roundtrip"]'>
              <span class="conversation-title">Roundtrip chat</span>
            </div>`;
        }, 100);
      },
    });
    const roundTripRead = listConversationPage({ account: 'u/0' });
    await vi.advanceTimersByTimeAsync(300);
    expect((await roundTripRead).items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(retainSpy).not.toHaveBeenCalled();
  });
});

describe('collapsed sidebar reveal after account switch', () => {
  it('reveals a collapsed sidebar on a second account after resetHistoryReveal without manual refresh', async () => {
    vi.useFakeTimers();

    // Account u/0 reveals its collapsed sidebar once (sets revealAttempted = true).
    const firstExpand = vi.fn((sidebar: HTMLElement) => {
      sidebar.innerHTML = `
        <div class="conversation" jslog='["c_chat_a"]'>
          <span class="conversation-title">Chat A</span>
        </div>`;
    });
    renderCollapsedSidebar({ onExpand: firstExpand });

    const firstRead = listConversationPage({ account: 'u/0' });
    await vi.advanceTimersByTimeAsync(300);
    const firstPage = await firstRead;
    expect(firstExpand).toHaveBeenCalledTimes(1);
    expect(firstPage.items.map((item) => item.id)).toEqual(['chat_a']);

    // Switch to u/1 (which also has a collapsed sidebar) and reset history reveal as lifecycle does.
    setPath('/u/1/app');
    syncAccountEpoch('u/1');
    resetHistoryReveal();

    const secondExpand = vi.fn((sidebar: HTMLElement) => {
      sidebar.innerHTML = `
        <div class="conversation" jslog='["c_chat_b"]'>
          <span class="conversation-title">Chat B</span>
        </div>`;
    });
    renderCollapsedSidebar({ onExpand: secondExpand });

    const secondRead = listConversationPage({ account: 'u/1' });
    await vi.advanceTimersByTimeAsync(300);
    const secondPage = await secondRead;

    expect(secondExpand).toHaveBeenCalledTimes(1);
    expect(secondPage.items.map((item) => item.id)).toContain('chat_b');
    expect(await conversationCache.cachedConversationAccount('chat_b')).toBe('u/1');
  });
});

describe('post-switch deferred live scrape', () => {
  it('defers cache writes while sidebar rows still match the previous account baseline', async () => {
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    renderExpandedSidebar([{ id: 'prev_a', title: 'Previous A' }]);

    // Switch to u/1 while DOM still shows u/0's rows.
    setPath('/u/1/app');
    syncAccountEpoch('u/1', ['prev_a']);

    const deferredPage = await listConversationPage({ account: 'u/1' });
    expect(deferredPage.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBeUndefined();

    // Once Gemini swaps the sidebar rows to u/1's chats, scraping resumes normally.
    renderExpandedSidebar([{ id: 'next_b', title: 'Next B' }]);
    const freshPage = await listConversationPage({ account: 'u/1' });
    expect(freshPage.items.map((item) => item.id)).toEqual(['next_b']);
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('next_b')).toBe('u/1');
  });
});

describe('conversationIndexQueryOptions', () => {
  it('forwards target account and AbortSignal to listConversationPage', async () => {
    setPath('/u/1/app');
    syncAccountEpoch('u/1');
    renderExpandedSidebar([{ id: 'hook_row', title: 'Hook row' }]);

    const controller = new AbortController();
    controller.abort();
    const options = conversationIndexQueryOptions('u/1');
    const abortedPage = await options.queryFn({ pageParam: null, signal: controller.signal });
    expect(abortedPage.items).toEqual([]);

    const activeController = new AbortController();
    const activePage = await options.queryFn({ pageParam: null, signal: activeController.signal });
    expect(activePage.items.map((item) => item.id)).toEqual(['hook_row']);
    expect(activePage.items[0]?.account).toBe('u/1');
  });
});
