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
  getSidebarSnapshot,
  listConversationPage,
  POST_SWITCH_DEFERRAL_TTL_MS,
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
  syncAccountEpoch();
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

  it('treats /app and /u/0/app transitions as the same primary account without incrementing epoch or deferring live rows', async () => {
    setPath('/app/chat_a');
    syncAccountEpoch();
    renderExpandedSidebar([{ id: 'chat_a', title: 'Primary Chat A' }]);
    const initialPage = await listConversationPage();
    expect(initialPage.items.map((item) => [item.id, item.account])).toEqual([['chat_a', 'u/0']]);

    const epochBefore = getAccountEpoch();

    // SPA transition from bare /app to /u/0/app keeps the same epoch and live rows.
    setPath('/u/0/app/chat_a');
    expect(getAccountEpoch()).toBe(epochBefore);
    const u0Page = await listConversationPage();
    expect(u0Page.items.map((item) => [item.id, item.account])).toEqual([['chat_a', 'u/0']]);

    // Transition back to bare /app also stays on u/0 without deferral.
    setPath('/app/chat_a');
    expect(getAccountEpoch()).toBe(epochBefore);
    const barePage = await listConversationPage();
    expect(barePage.items.map((item) => [item.id, item.account])).toEqual([['chat_a', 'u/0']]);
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

  it('installs deferredBaseline and invalidates in-flight reads when syncAccountEpoch(nextAccount, baseline) runs after a premature syncAccountEpoch(nextAccount)', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');

    // No prior sidebar snapshot was recorded for u/0, so premature sync has no fallback baseline.
    setPath('/u/1/app');
    const prematureEpoch = syncAccountEpoch('u/1');

    // Start an unguarded in-flight read on u/1 while the sidebar is collapsed and about to expand with outgoing rows.
    renderCollapsedSidebar({
      onExpand: (sidebar) => {
        window.setTimeout(() => {
          sidebar.innerHTML = `
            <div class="conversation" jslog='["c_prev_a"]'>
              <span class="conversation-title">Previous A</span>
            </div>`;
        }, 100);
      },
    });
    const inFlight = listConversationPage({ account: 'u/1' });
    await vi.advanceTimersByTimeAsync(50);

    // Lifecycle's 300ms poll catches up and supplies u/0's baseline for u/1.
    const baselineEpoch = syncAccountEpoch('u/1', ['prev_a']);
    expect(baselineEpoch).toBe(prematureEpoch + 1);
    // Calling again on the same epoch with the same baseline is idempotent.
    expect(syncAccountEpoch('u/1', ['prev_a'])).toBe(baselineEpoch);

    await vi.advanceTimersByTimeAsync(300);
    expect((await inFlight).items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();

    // Subsequent reads while outgoing rows remain in DOM stay deferred.
    renderExpandedSidebar([{ id: 'prev_a', title: 'Previous A' }]);
    const deferredPage = await listConversationPage({ account: 'u/1' });
    expect(deferredPage.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBeUndefined();

    // Once DOM swaps to u/1's rows, scraping resumes normally.
    renderExpandedSidebar([{ id: 'next_b', title: 'Next B' }]);
    const freshPage = await listConversationPage({ account: 'u/1' });
    expect(freshPage.items.map((item) => item.id)).toEqual(['next_b']);
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('next_b')).toBe('u/1');
  });

  it('preserves deferral when an early isReadValid poll advances trackedAccount before lifecycle supplies previousBaselineIds', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');

    // An in-flight u/0 read polls isReadValid every 50ms.
    renderCollapsedSidebar({
      onExpand: () => {
        window.setTimeout(() => {
          // URL switches to u/1 during the 300ms poll window; u/0's 50ms poll calls isReadValid -> syncAccountEpoch('u/1').
          setPath('/u/1/app');
        }, 60);
      },
    });
    const outgoingRead = listConversationPage({ account: 'u/0' });
    await vi.advanceTimersByTimeAsync(150);
    expect((await outgoingRead).items).toEqual([]);

    const epochBeforeLifecycle = getAccountEpoch();
    // Lifecycle later runs handleAccountChange and supplies u/0's baseline.
    const epochAfterLifecycle = syncAccountEpoch('u/1', ['prev_a']);
    expect(epochAfterLifecycle).toBe(epochBeforeLifecycle + 1);

    renderExpandedSidebar([{ id: 'prev_a', title: 'Previous A' }]);
    const deferredPage = await listConversationPage({ account: 'u/1' });
    expect(deferredPage.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBeUndefined();
  });

  it('defers early listConversationPage during the 300ms poll window using lastObservedSidebar from getSidebarSnapshot', async () => {
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    renderExpandedSidebar([{ id: 'prev_a', title: 'Previous A' }]);
    // Normal boot/mutation snapshot on u/0 records lastObservedSidebar.
    expect(getSidebarSnapshot().ids).toEqual(['prev_a']);

    // URL switches to u/1 before lifecycle's 300ms poll runs handleAccountChange.
    setPath('/u/1/app');

    // Early query for u/1 runs without lifecycle having called syncAccountEpoch('u/1', ['prev_a']).
    const earlyPage = await listConversationPage({ account: 'u/1' });
    expect(earlyPage.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBeUndefined();

    // Lifecycle later calls syncAccountEpoch('u/1', ['prev_a']); baseline is already installed.
    const epochBefore = getAccountEpoch();
    expect(syncAccountEpoch('u/1', ['prev_a'])).toBe(epochBefore);

    // Still deferred while DOM shows u/0's rows.
    const stillDeferred = await listConversationPage({ account: 'u/1' });
    expect(stillDeferred.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();

    // Once Gemini swaps bard-sidenav to u/1's rows, scraping resumes.
    renderExpandedSidebar([{ id: 'next_b', title: 'Next B' }]);
    const freshPage = await listConversationPage({ account: 'u/1' });
    expect(freshPage.items.map((item) => item.id)).toEqual(['next_b']);
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('next_b')).toBe('u/1');
  });

  it('defers early searchConversationPage during the 300ms poll window using lastObservedSidebar from a prior live scrape', async () => {
    renderExpandedSidebar([{ id: 'prev_a', title: 'Secret A' }]);
    // Prior non-deferred live scrape on u/0 populates lastObservedSidebar and caches prev_a under u/0.
    const initialPage = await listConversationPage({ account: 'u/0' });
    expect(initialPage.items.map((item) => item.id)).toEqual(['prev_a']);
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBe('u/0');

    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    // URL switches to u/1 before lifecycle runs handleAccountChange; DOM still has u/0's rows.
    setPath('/u/1/app');

    const earlySearch = await searchConversationPage('secret', null, { account: 'u/1' });
    expect(rememberSpy).not.toHaveBeenCalled();
    // Outgoing row remains owned by u/0 (from cross-account cache) and is not overwritten with u/1.
    expect(earlySearch.items.find((item) => item.id === 'prev_a')?.account).toBe('u/0');
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBe('u/0');

    // Once DOM swaps to u/1's rows, search resumes and persists u/1's rows.
    renderExpandedSidebar([{ id: 'next_b', title: 'Secret B' }]);
    const freshSearch = await searchConversationPage('secret', null, { account: 'u/1' });
    expect(freshSearch.items.map((item) => item.id)).toContain('next_b');
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('next_b')).toBe('u/1');
    expect(await conversationCache.cachedConversationAccount('prev_a')).toBe('u/0');
  });

  it('does not record collapsed, missing, empty, or deferred sidebars and allows immediate scraping if DOM already swapped', async () => {
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');

    // Collapsed sidebar should not record lastObservedSidebar.
    renderCollapsedSidebar({});
    expect(getSidebarSnapshot().collapsed).toBe(true);

    // Missing sidebar should not record lastObservedSidebar.
    document.body.innerHTML = '';
    expect(getSidebarSnapshot().hasSidebar).toBe(false);

    // Empty expanded sidebar should not record lastObservedSidebar.
    renderExpandedSidebar([]);
    expect(getSidebarSnapshot().ids).toEqual([]);

    // Switch to u/1 with outgoing baseline while DOM still has prev_a (deferred).
    renderExpandedSidebar([{ id: 'prev_a', title: 'Previous A' }]);
    setPath('/u/1/app');
    syncAccountEpoch('u/1', ['prev_a']);
    // Snapshot while deferred must NOT record prev_a under u/1.
    expect(getSidebarSnapshot().ids).toEqual(['prev_a']);

    // Switch immediately to u/2 where DOM already has u/2's rows (and never recorded prev_a for u/1).
    setPath('/u/2/app');
    renderExpandedSidebar([{ id: 'next_c', title: 'Next C' }]);
    syncAccountEpoch('u/2', ['prev_a']);
    const immediatePage = await listConversationPage({ account: 'u/2' });
    expect(immediatePage.items.map((item) => item.id)).toEqual(['next_c']);
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('next_c')).toBe('u/2');
  });

  it('expires deferredBaseline after POST_SWITCH_DEFERRAL_TTL_MS when sidebar IDs stay unchanged', async () => {
    vi.useFakeTimers();
    const rememberSpy = vi.spyOn(conversationCache, 'rememberConversations');
    renderExpandedSidebar([{ id: 'shared_id', title: 'Unchanged Row' }]);

    // Real account switch where the sidebar IDs happen to stay identical.
    setPath('/u/1/app');
    syncAccountEpoch('u/1', ['shared_id']);

    // Before expiry, deferral protects outgoing rows.
    const deferredPage = await listConversationPage({ account: 'u/1' });
    expect(deferredPage.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();

    // Still deferred just before the TTL boundary.
    await vi.advanceTimersByTimeAsync(POST_SWITCH_DEFERRAL_TTL_MS - 1);
    const stillDeferred = await listConversationPage({ account: 'u/1' });
    expect(stillDeferred.items).toEqual([]);
    expect(rememberSpy).not.toHaveBeenCalled();

    // Once the TTL elapses, deferral clears automatically instead of deadlocking forever.
    await vi.advanceTimersByTimeAsync(1);
    const recoveredPage = await listConversationPage({ account: 'u/1' });
    expect(recoveredPage.items.map((item) => item.id)).toEqual(['shared_id']);
    expect(rememberSpy).toHaveBeenCalledTimes(1);
    expect(await conversationCache.cachedConversationAccount('shared_id')).toBe('u/1');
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
