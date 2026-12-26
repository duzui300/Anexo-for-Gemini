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

import {
  cachedConversationSummaries,
  clearConversationCache,
} from '../../src/gemini/conversation-cache';
import {
  listConversationPage,
  resetHistoryReveal,
  setOnCompleteHistoryReconciled,
  syncAccountEpoch,
} from '../../src/gemini/conversations';

const CACHE_KEY = 'anexo:gemini-conversation-cache';

function setOnline(online: boolean): void {
  Object.defineProperty(navigator, 'onLine', {
    value: online,
    configurable: true,
  });
}

function rowHtml(id: string, title: string): string {
  return `
    <div class="conversation" jslog='["c_${id}"]'>
      <span class="conversation-title">${title}</span>
    </div>
  `;
}

function renderExpandedHistoryWithScroller(
  rows: Array<{ id: string; title: string }> = [{ id: 'liveaaaaaaaaaaaa', title: 'Live chat' }],
  options: { loadingIndicator?: boolean } = {},
): { sidebar: HTMLElement; list: HTMLElement; scroller: HTMLElement } {
  document.body.innerHTML = `
    <bard-sidenav>
      <div class="chat-history">
        ${rows.map((row) => rowHtml(row.id, row.title)).join('')}
      </div>
      ${options.loadingIndicator ? '<div role="progressbar" class="loading-indicator"></div>' : ''}
      <infinite-scroller></infinite-scroller>
    </bard-sidenav>
  `;
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
  const list = document.querySelector<HTMLElement>('.chat-history')!;
  sidebar.getBoundingClientRect = () =>
    ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;
  const scroller = document.querySelector<HTMLElement>('infinite-scroller')!;
  Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
  return { sidebar, list, scroller };
}

beforeEach(async () => {
  for (const key of Object.keys(mockState.store)) delete mockState.store[key];
  await clearConversationCache();
  history.replaceState({}, '', '/u/0/app');
  syncAccountEpoch('u/0');
  resetHistoryReveal();
  setOnline(true);
  setOnCompleteHistoryReconciled(null);
});

afterEach(async () => {
  setOnCompleteHistoryReconciled(null);
  setOnline(true);
  resetHistoryReveal();
  document.body.innerHTML = '';
  history.replaceState({}, '', '/');
  await clearConversationCache();
  vi.useRealTimers();
});

describe('listConversationPage live paging, timeouts, and confirmed exhaustion', () => {
  it('preserves cursor and returns timeout without pruning on a slow batch that resolves on retry', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      liveaaaaaaaaaaaa: {
        id: 'liveaaaaaaaaaaaa',
        title: 'Live chat',
        lastSeen: 2000,
        account: 'u/0',
      },
      older_u0: { id: 'older_u0', title: 'Older chat', lastSeen: 1000, account: 'u/0' },
    };
    const { list, sidebar } = renderExpandedHistoryWithScroller(
      [{ id: 'liveaaaaaaaaaaaa', title: 'Live chat' }],
      { loadingIndicator: true },
    );
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    // Attempt 1: Gemini is still loading after 2.5s timeout -> returns timeout with preserved cursor.
    const pending = listConversationPage({ cursor: 'liveaaaaaaaaaaaa', limit: 40, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(2_600);
    const timedOut = await pending;

    expect(timedOut.status).toBe('timeout');
    expect(timedOut.cursor).toBe('liveaaaaaaaaaaaa');
    expect(timedOut.items).toEqual([]);
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('older_u0');

    // Attempt 2 (retry): slow batch resolves and appends the older live row.
    sidebar.querySelector('[role="progressbar"]')?.remove();
    const scroller = sidebar.querySelector<HTMLElement>('infinite-scroller')!;
    scroller.addEventListener(
      'scroll',
      () => {
        list.insertAdjacentHTML('beforeend', rowHtml('older_u0', 'Older chat'));
      },
      { once: true },
    );

    const retryPending = listConversationPage({
      cursor: timedOut.cursor,
      limit: 40,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(100);
    const retried = await retryPending;

    expect(retried.status).toBe('ok');
    expect(retried.items.map((item) => item.id)).toEqual(['older_u0']);
    expect(retried.cursor).toBe('older_u0');
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('older_u0');
  });

  it('returns offline with preserved cursor and never prunes when browser is offline', async () => {
    mockState.store[CACHE_KEY] = {
      liveaaaaaaaaaaaa: {
        id: 'liveaaaaaaaaaaaa',
        title: 'Live chat',
        lastSeen: 2000,
        account: 'u/0',
      },
      cached_u0: { id: 'cached_u0', title: 'Cached u/0', lastSeen: 1000, account: 'u/0' },
    };
    renderExpandedHistoryWithScroller([{ id: 'liveaaaaaaaaaaaa', title: 'Live chat' }]);
    setOnline(false);
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const page = await listConversationPage({
      cursor: 'liveaaaaaaaaaaaa',
      limit: 40,
      account: 'u/0',
    });

    expect(page.status).toBe('offline');
    expect(page.cursor).toBe('liveaaaaaaaaaaaa');
    expect(page.items).toEqual([]);
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain(
      'cached_u0',
    );
  });

  it('emits all 60 live rows in 20-row batches with zero skips despite 60 multi-account cached rows and PAGE_SIZE=40', async () => {
    vi.useFakeTimers();
    const cached: Record<string, unknown> = {};
    for (let i = 0; i < 30; i += 1) {
      cached[`cached_u0_${i}`] = {
        id: `cached_u0_${i}`,
        title: `Cached u0 ${i}`,
        lastSeen: 5000 - i,
        account: 'u/0',
      };
      cached[`cached_u1_${i}`] = {
        id: `cached_u1_${i}`,
        title: `Cached u1 ${i}`,
        lastSeen: 5000 - i,
        account: 'u/1',
      };
    }
    mockState.store[CACHE_KEY] = cached;

    const allLive = Array.from({ length: 60 }, (_, i) => ({
      id: `live_${String(i).padStart(2, '0')}`,
      title: `Live chat ${i}`,
    }));
    const { list, scroller } = renderExpandedHistoryWithScroller(allLive.slice(0, 20));
    let renderedCount = 20;
    scroller.addEventListener('scroll', () => {
      if (renderedCount >= allLive.length) return;
      const nextBatch = allLive.slice(renderedCount, renderedCount + 20);
      renderedCount += nextBatch.length;
      list.insertAdjacentHTML(
        'beforeend',
        nextBatch.map((row) => rowHtml(row.id, row.title)).join(''),
      );
    });

    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const collectedIds: string[] = [];
    let cursor: string | null = null;
    let lastStatus: string | undefined;

    for (let safety = 0; safety < 10; safety += 1) {
      const pending = listConversationPage({ cursor, limit: 40, account: 'u/0' });
      await vi.advanceTimersByTimeAsync(4_000);
      const page = await pending;
      collectedIds.push(...page.items.map((item) => item.id));
      cursor = page.cursor;
      lastStatus = page.status;
      if (!cursor) break;
    }

    expect(collectedIds).toEqual(allLive.map((row) => row.id));
    expect(lastStatus).toBe('exhausted');
    expect(onComplete).toHaveBeenCalledTimes(1);
    const [reconciledAccount, staleIds] = onComplete.mock.calls[0] as [string, readonly string[]];
    expect(reconciledAccount).toBe('u/0');
    expect(staleIds).toHaveLength(30);
    expect(staleIds.every((id) => id.startsWith('cached_u0_'))).toBe(true);
    // Other account's 30 cached rows remain completely untouched.
    expect(await cachedConversationSummaries('u/1')).toHaveLength(30);
  });

  it('runs confirmed exhaustion double-check on scrollable sidebar and prunes only active account stale rows', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Deleted u0', lastSeen: 2000, account: 'u/0' },
      keep_u1: { id: 'keep_u1', title: 'Kept u1', lastSeen: 1000, account: 'u/1' },
    };
    const { scroller } = renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
    const scrollSpy = vi.fn();
    scroller.addEventListener('scroll', scrollSpy);
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 40, account: 'u/0' });
    // After first scroll check (2500ms) + settle (350ms) + second scroll check (500ms)
    await vi.advanceTimersByTimeAsync(4_000);
    const page = await pending;

    // Two scroll attempts confirm true end-of-history.
    expect(scrollSpy).toHaveBeenCalledTimes(2);
    expect(page.status).toBe('exhausted');
    expect(page.cursor).toBeNull();
    expect(page.items).toEqual([]);
    expect(onComplete).toHaveBeenCalledWith('u/0', ['stale_u0']);
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toEqual(['live_1']);
    expect((await cachedConversationSummaries('u/1')).map((item) => item.id)).toEqual(['keep_u1']);
  });

  it('does not exhaust or prune if late rows arrive during the second confirmation scroll check', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Still cached', lastSeen: 2000, account: 'u/0' },
    };
    const { list, scroller } = renderExpandedHistoryWithScroller([
      { id: 'live_1', title: 'Live 1' },
    ]);
    let scrollCount = 0;
    scroller.addEventListener('scroll', () => {
      scrollCount += 1;
      if (scrollCount === 2) {
        list.insertAdjacentHTML('beforeend', rowHtml('late_2', 'Late batch row'));
      }
    });
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 40, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(3_500);
    const page = await pending;

    expect(scrollCount).toBe(2);
    expect(page.status).toBe('ok');
    expect(page.items.map((item) => item.id)).toEqual(['late_2']);
    expect(page.cursor).toBe('late_2');
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('stale_u0');
  });

  it('does not exhaust or prune when scroller cannot reach the bottom', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Cached u0', lastSeen: 2000, account: 'u/0' },
    };
    const { scroller } = renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
    // Simulate a scroller stuck above the bottom.
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => 0,
      set: () => {},
      configurable: true,
    });
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 40, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(3_000);
    const page = await pending;

    expect(page.status).toBe('timeout');
    expect(page.cursor).toBe('live_1');
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('stale_u0');
  });

  it('pages through active-account cached rows using cache-phase cursors when no live rows are rendered', async () => {
    mockState.store[CACHE_KEY] = {
      c1: { id: 'c1', title: 'Cached 1', lastSeen: 3000, account: 'u/0' },
      c2: { id: 'c2', title: 'Cached 2', lastSeen: 2000, account: 'u/0' },
      c3: { id: 'c3', title: 'Cached 3', lastSeen: 1000, account: 'u/0' },
      other: { id: 'other', title: 'Other account', lastSeen: 4000, account: 'u/1' },
    };

    const first = await listConversationPage({ limit: 2, account: 'u/0' });
    expect(first.items.map((item) => item.id)).toEqual(['c1', 'c2']);
    expect(first.cursor).toBe('cache:c2');
    expect(first.status).toBe('ok');

    const second = await listConversationPage({ cursor: first.cursor, limit: 2, account: 'u/0' });
    expect(second.items.map((item) => item.id)).toEqual(['c3']);
    expect(second.cursor).toBeNull();
    expect(second.status).toBe('exhausted');
  });

  it('validates computed overflowY on fallback scrollers and inspects all bard-sidenav containers', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <bard-sidenav id="nav-first">
        <div class="non-scrollable-wrapper" style="overflow-y: hidden">
          <div class="chat-history">
            ${rowHtml('live_overflow_1', 'First row')}
          </div>
        </div>
      </bard-sidenav>
      <bard-sidenav id="nav-second">
        <div class="fallback-scroller" style="overflow-y: auto"></div>
      </bard-sidenav>
    `;

    const firstNav = document.getElementById('nav-first')!;
    const secondNav = document.getElementById('nav-second')!;
    for (const nav of [firstNav, secondNav]) {
      nav.getBoundingClientRect = () =>
        ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;
    }

    const hiddenWrapper = document.querySelector<HTMLElement>('.non-scrollable-wrapper')!;
    Object.defineProperty(hiddenWrapper, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(hiddenWrapper, 'scrollHeight', { value: 600, configurable: true });
    const hiddenScrollSpy = vi.fn();
    hiddenWrapper.addEventListener('scroll', hiddenScrollSpy);

    const fallbackScroller = document.querySelector<HTMLElement>('.fallback-scroller')!;
    Object.defineProperty(fallbackScroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(fallbackScroller, 'scrollHeight', { value: 500, configurable: true });
    const list = document.querySelector<HTMLElement>('.chat-history')!;
    const fallbackScrollSpy = vi.fn(() => {
      list.insertAdjacentHTML('beforeend', rowHtml('live_overflow_2', 'Second row'));
    });
    fallbackScroller.addEventListener('scroll', fallbackScrollSpy, { once: true });

    const pending = listConversationPage({ cursor: 'live_overflow_1', limit: 20, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(150);
    const page = await pending;

    expect(hiddenScrollSpy).not.toHaveBeenCalled();
    expect(fallbackScrollSpy).toHaveBeenCalledTimes(1);
    expect(page.status).toBe('ok');
    expect(page.items.map((item) => item.id)).toEqual(['live_overflow_2']);
  });

  it('reveals a collapsed sidebar to scrape history rows and restores collapsed state', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
        <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
        <div class="chat-history"></div>
      </bard-sidenav>
    `;
    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    const list = sidebar.querySelector<HTMLElement>('.chat-history')!;

    let collapsed = true;
    const rectFor = (width: number, height: number) =>
      ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
    sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
    expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
    closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));

    const expandSpy = vi.fn(() => {
      collapsed = false;
      sidebar.classList.remove('collapsed');
      expandBtn.hidden = true;
      closeBtn.hidden = false;
      window.setTimeout(() => {
        list.insertAdjacentHTML(
          'beforeend',
          rowHtml('revealed_1', 'Revealed chat 1') + rowHtml('revealed_2', 'Revealed chat 2'),
        );
      }, 60);
    });
    const closeSpy = vi.fn(() => {
      collapsed = true;
      sidebar.classList.add('collapsed');
      expandBtn.hidden = false;
      closeBtn.hidden = true;
    });
    expandBtn.addEventListener('click', expandSpy);
    closeBtn.addEventListener('click', closeSpy);

    // Concurrent calls share the single in-flight reveal without double-clicking expand.
    const [pendingA, pendingB] = [
      listConversationPage({ limit: 20, account: 'u/0' }),
      listConversationPage({ limit: 20, account: 'u/0' }),
    ];
    await vi.advanceTimersByTimeAsync(400);
    const [pageA, pageB] = await Promise.all([pendingA, pendingB]);

    expect(expandSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
    expect(pageA.items.map((item) => item.id)).toEqual(['revealed_1', 'revealed_2']);
    expect(pageB.items.map((item) => item.id)).toEqual(['revealed_1', 'revealed_2']);
  });

  it('returns offline and restores the rail when the browser goes offline while expanding for older rows', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      cached_1: { id: 'cached_1', title: 'Cached 1', lastSeen: 2000, account: 'u/0' },
    };
    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
        <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
        <div class="chat-history">
          ${rowHtml('live_1', 'Live 1')}
        </div>
      </bard-sidenav>
    `;
    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;

    let collapsed = true;
    const rectFor = (width: number, height: number) =>
      ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
    sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
    expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
    closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));

    expandBtn.addEventListener('click', () => {
      collapsed = false;
      sidebar.classList.remove('collapsed');
      expandBtn.hidden = true;
      closeBtn.hidden = false;
      // Network drops right after the rail expands.
      setOnline(false);
    });
    const closeSpy = vi.fn(() => {
      collapsed = true;
      sidebar.classList.add('collapsed');
      expandBtn.hidden = false;
      closeBtn.hidden = true;
    });
    closeBtn.addEventListener('click', closeSpy);

    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(400);
    const page = await pending;

    expect(page.status).toBe('offline');
    expect(page.cursor).toBe('live_1');
    expect(page.items).toEqual([]);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('cached_1');
  });

  it('resumes after the nearest surviving fallback anchor when a live cursor vanishes', async () => {
    vi.useFakeTimers();
    const { list, scroller } = renderExpandedHistoryWithScroller([
      { id: 'live_1', title: 'Live 1' },
      { id: 'live_2', title: 'Live 2' },
      // live_3 (the cursor) vanished before local cache removal ran.
      { id: 'live_4', title: 'Live 4' },
    ]);
    scroller.addEventListener(
      'scroll',
      () => {
        list.insertAdjacentHTML('beforeend', rowHtml('live_5', 'Live 5'));
      },
      { once: true },
    );

    const pending = listConversationPage({
      cursor: 'live_3',
      fallbackAnchors: ['live_1', 'live_2'],
      limit: 40,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(150);
    const page = await pending;

    expect(page.status).toBe('ok');
    expect(page.items.map((item) => item.id)).toEqual(['live_4', 'live_5']);
    expect(page.cursor).toBe('live_5');
    expect(page.liveItemCount).toBe(2);
  });

  it('resumes after the nearest surviving fallback anchor when a cache cursor vanishes', async () => {
    mockState.store[CACHE_KEY] = {
      c1: { id: 'c1', title: 'Cached 1', lastSeen: 5000, account: 'u/0' },
      c2: { id: 'c2', title: 'Cached 2', lastSeen: 4000, account: 'u/0' },
      // c3 vanished from cache.
      c4: { id: 'c4', title: 'Cached 4', lastSeen: 2000, account: 'u/0' },
      c5: { id: 'c5', title: 'Cached 5', lastSeen: 1000, account: 'u/0' },
    };

    const page = await listConversationPage({
      cursor: 'cache:c3',
      fallbackAnchors: ['c1', 'c2'],
      limit: 2,
      account: 'u/0',
    });

    expect(page.items.map((item) => item.id)).toEqual(['c4', 'c5']);
    expect(page.cursor).toBeNull();
    expect(page.status).toBe('exhausted');
    expect(page.liveItemCount).toBe(0);
  });

  it('resumes from index 0 when a vanished live or cache cursor has no surviving fallback anchors', async () => {
    vi.useFakeTimers();
    const { list, scroller } = renderExpandedHistoryWithScroller([
      { id: 'live_a', title: 'Live A' },
      { id: 'live_b', title: 'Live B' },
    ]);
    scroller.addEventListener(
      'scroll',
      () => {
        list.insertAdjacentHTML('beforeend', rowHtml('live_c', 'Live C'));
      },
      { once: true },
    );

    const livePending = listConversationPage({
      cursor: 'vanished_live',
      fallbackAnchors: ['also_vanished'],
      limit: 2,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(150);
    const livePage = await livePending;

    expect(livePage.status).toBe('ok');
    expect(livePage.items.map((item) => item.id)).toEqual(['live_a', 'live_b']);
    expect(livePage.cursor).toBe('live_b');
    expect(livePage.liveItemCount).toBe(2);

    // Cache phase with no surviving anchors also resumes from index 0.
    document.body.innerHTML = '';
    await clearConversationCache();
    mockState.store[CACHE_KEY] = {
      cache_a: { id: 'cache_a', title: 'Cache A', lastSeen: 3000, account: 'u/0' },
      cache_b: { id: 'cache_b', title: 'Cache B', lastSeen: 2000, account: 'u/0' },
      cache_c: { id: 'cache_c', title: 'Cache C', lastSeen: 1000, account: 'u/0' },
    };

    const cachePage = await listConversationPage({
      cursor: 'cache:vanished_cache',
      fallbackAnchors: ['also_vanished'],
      limit: 2,
      account: 'u/0',
    });

    expect(cachePage.status).toBe('ok');
    expect(cachePage.items.map((item) => item.id)).toEqual(['cache_a', 'cache_b']);
    expect(cachePage.cursor).toBe('cache:cache_b');
    expect(cachePage.liveItemCount).toBe(0);
  });

  it('never echoes a dead cursor when liveItems is empty after olderResult === grew', async () => {
    vi.useFakeTimers();
    const { list, scroller } = renderExpandedHistoryWithScroller([
      { id: 'live_1', title: 'Live 1' },
      { id: 'live_2', title: 'Live 2' },
    ]);
    // Growth prepends a row above the surviving anchor live_2, so start === hydratedLive.length
    // and liveItems is empty while olderResult === 'grew'.
    scroller.addEventListener(
      'scroll',
      () => {
        list.insertAdjacentHTML('afterbegin', rowHtml('live_0', 'Live 0'));
      },
      { once: true },
    );

    const pending = listConversationPage({
      cursor: 'vanished_live_3',
      fallbackAnchors: ['live_1', 'live_2'],
      limit: 40,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(150);
    const page = await pending;

    expect(page.status).toBe('ok');
    expect(page.items).toEqual([]);
    expect(page.cursor).toBe('live_2');
    expect(page.cursor).not.toBe('vanished_live_3');
  });

  it('records liveItemCount on mixed transition pages separating live and cached-only rows', async () => {
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 4000, account: 'u/0' },
      cached_1: { id: 'cached_1', title: 'Cached 1', lastSeen: 3000, account: 'u/0' },
      cached_2: { id: 'cached_2', title: 'Cached 2', lastSeen: 2000, account: 'u/0' },
    };
    // Render live row without bard-sidenav so live rows finish immediately and transition to cache.
    document.body.innerHTML = `<div class="chat-history">${rowHtml('live_1', 'Live 1')}</div>`;

    const page = await listConversationPage({ limit: 2, account: 'u/0' });

    expect(page.items.map((item) => item.id)).toEqual(['live_1', 'cached_1']);
    expect(page.liveItemCount).toBe(1);
    expect(page.cursor).toBe('cache:cached_1');
  });

  it('expands a collapsed rail with a mounted scroller, confirms exhaustion, reconciles cache, and collapses after settle', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Deleted u0', lastSeen: 2000, account: 'u/0' },
      keep_u1: { id: 'keep_u1', title: 'Kept u1', lastSeen: 1000, account: 'u/1' },
    };
    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
        <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
        <div class="chat-history">
          ${rowHtml('live_1', 'Live 1')}
        </div>
        <infinite-scroller></infinite-scroller>
      </bard-sidenav>
    `;
    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    const scroller = sidebar.querySelector<HTMLElement>('infinite-scroller')!;
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });

    let collapsed = true;
    const rectFor = (width: number, height: number) =>
      ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
    sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
    expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
    closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));

    const expandSpy = vi.fn(() => {
      collapsed = false;
      sidebar.classList.remove('collapsed');
      expandBtn.hidden = true;
      closeBtn.hidden = false;
    });
    const closeSpy = vi.fn(() => {
      collapsed = true;
      sidebar.classList.add('collapsed');
      expandBtn.hidden = false;
      closeBtn.hidden = true;
    });
    const scrollSpy = vi.fn();
    expandBtn.addEventListener('click', expandSpy);
    closeBtn.addEventListener('click', closeSpy);
    scroller.addEventListener('scroll', scrollSpy);

    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 40, account: 'u/0' });
    // Expand settle (250ms) + first scroll check (2500ms) + exhaustion settle (350ms) + confirm scroll (500ms)
    await vi.advanceTimersByTimeAsync(4_000);
    const page = await pending;

    expect(expandSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledTimes(2);
    expect(page.status).toBe('exhausted');
    expect(page.cursor).toBeNull();
    expect(page.items).toEqual([]);
    expect(onComplete).toHaveBeenCalledWith('u/0', ['stale_u0']);
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toEqual(['live_1']);
    expect((await cachedConversationSummaries('u/1')).map((item) => item.id)).toEqual(['keep_u1']);
    // Rail stays open briefly until settle, then collapses back.
    expect(closeSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_600);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
  });

  it('completes paging as exhausted without toggling when an expanded sidebar coexists with a hidden secondary bard-sidenav', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Deleted u0', lastSeen: 2000, account: 'u/0' },
    };
    document.body.innerHTML = `
      <bard-sidenav id="hidden-secondary" class="collapsed">
        <div role="progressbar" class="loading-indicator"></div>
        <infinite-scroller class="hidden-scroller"></infinite-scroller>
      </bard-sidenav>
      <bard-sidenav id="primary-expanded">
        <button type="button" class="side-nav-sparkle-button" aria-expanded="false" hidden>Open</button>
        <button type="button" jslog="312264;track:click" aria-expanded="true">Close</button>
        <div class="chat-history">
          ${rowHtml('live_1', 'Live 1')}
        </div>
        <infinite-scroller class="primary-scroller"></infinite-scroller>
      </bard-sidenav>
    `;
    const hiddenNav = document.getElementById('hidden-secondary')!;
    const primaryNav = document.getElementById('primary-expanded')!;
    const expandBtn = primaryNav.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closeBtn = primaryNav.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    const hiddenScroller = hiddenNav.querySelector<HTMLElement>('.hidden-scroller')!;
    const primaryScroller = primaryNav.querySelector<HTMLElement>('.primary-scroller')!;

    hiddenNav.getBoundingClientRect = () =>
      ({ width: 0, height: 600, top: 0, left: 0, right: 0, bottom: 600 }) as DOMRect;
    primaryNav.getBoundingClientRect = () =>
      ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;
    expandBtn.getBoundingClientRect = () =>
      ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect;
    closeBtn.getBoundingClientRect = () =>
      ({ width: 36, height: 36, top: 8, left: 8, right: 44, bottom: 44 }) as DOMRect;

    for (const scroller of [hiddenScroller, primaryScroller]) {
      Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
      Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
    }

    const expandSpy = vi.fn();
    const closeSpy = vi.fn();
    const hiddenScrollSpy = vi.fn();
    const primaryScrollSpy = vi.fn();
    expandBtn.addEventListener('click', expandSpy);
    closeBtn.addEventListener('click', closeSpy);
    hiddenScroller.addEventListener('scroll', hiddenScrollSpy);
    primaryScroller.addEventListener('scroll', primaryScrollSpy);

    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'live_1', limit: 40, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(4_000);
    const page = await pending;

    expect(expandSpy).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(hiddenScrollSpy).not.toHaveBeenCalled();
    expect(primaryScrollSpy).toHaveBeenCalledTimes(2);
    expect(page.status).toBe('exhausted');
    expect(page.cursor).toBeNull();
    expect(onComplete).toHaveBeenCalledWith('u/0', ['stale_u0']);
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toEqual(['live_1']);
  });

  it('restores the collapsed rail immediately without pruning when going offline or aborting while expanded during scroll', async () => {
    vi.useFakeTimers();
    const setupCollapsedWithScroller = () => {
      document.body.innerHTML = `
        <bard-sidenav class="collapsed">
          <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
          <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
          <div class="chat-history">
            ${rowHtml('live_1', 'Live 1')}
          </div>
          <infinite-scroller></infinite-scroller>
        </bard-sidenav>
      `;
      const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
      const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
      const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
      const scroller = sidebar.querySelector<HTMLElement>('infinite-scroller')!;
      Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
      Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });

      let collapsed = true;
      const rectFor = (width: number, height: number) =>
        ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
      sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
      expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
      closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));

      expandBtn.addEventListener('click', () => {
        collapsed = false;
        sidebar.classList.remove('collapsed');
        expandBtn.hidden = true;
        closeBtn.hidden = false;
      });
      const closeSpy = vi.fn(() => {
        collapsed = true;
        sidebar.classList.add('collapsed');
        expandBtn.hidden = false;
        closeBtn.hidden = true;
      });
      closeBtn.addEventListener('click', closeSpy);
      return { sidebar, scroller, closeSpy };
    };

    // Case 1: goes offline during scroll wait after expanding.
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      cached_1: { id: 'cached_1', title: 'Cached 1', lastSeen: 2000, account: 'u/0' },
    };
    const offlineCase = setupCollapsedWithScroller();
    offlineCase.scroller.addEventListener(
      'scroll',
      () => {
        setOnline(false);
      },
      { once: true },
    );
    const onCompleteOffline = vi.fn();
    setOnCompleteHistoryReconciled(onCompleteOffline);

    const offlinePending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(2_800);
    const offlinePage = await offlinePending;

    expect(offlinePage.status).toBe('offline');
    expect(offlinePage.cursor).toBe('live_1');
    expect(offlineCase.closeSpy).toHaveBeenCalledTimes(1);
    expect(offlineCase.sidebar.classList.contains('collapsed')).toBe(true);
    expect(onCompleteOffline).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('cached_1');

    // Case 2: ReadGuard aborts via AbortSignal while rail is expanded during scroll wait.
    setOnline(true);
    const abortCase = setupCollapsedWithScroller();
    const controller = new AbortController();
    abortCase.scroller.addEventListener(
      'scroll',
      () => {
        controller.abort();
      },
      { once: true },
    );
    const onCompleteAbort = vi.fn();
    setOnCompleteHistoryReconciled(onCompleteAbort);

    const abortPending = listConversationPage({
      cursor: 'live_1',
      limit: 20,
      account: 'u/0',
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(300);
    const abortPage = await abortPending;

    expect(abortPage.items).toEqual([]);
    expect(abortCase.closeSpy).toHaveBeenCalledTimes(1);
    expect(abortCase.sidebar.classList.contains('collapsed')).toBe(true);
    expect(onCompleteAbort).not.toHaveBeenCalled();
    expect((await cachedConversationSummaries('u/0')).map((item) => item.id)).toContain('cached_1');
  });

  it('hands off live tail to cached-only rows via encodeCacheCursor for both partial and zero remaining capacity', async () => {
    vi.useFakeTimers();
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 5000, account: 'u/0' },
      live_2: { id: 'live_2', title: 'Live 2', lastSeen: 4000, account: 'u/0' },
      cached_1: { id: 'cached_1', title: 'Cached 1', lastSeen: 3000, account: 'u/0' },
      cached_2: { id: 'cached_2', title: 'Cached 2', lastSeen: 2000, account: 'u/0' },
    };
    // Collapsed sidebar with no expand button: loadOlderHistory returns 'unavailable',
    // so live rows end without pruning and hand off to cachedOnly.
    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <div class="chat-history">
          ${rowHtml('live_1', 'Live 1')}
          ${rowHtml('live_2', 'Live 2')}
        </div>
      </bard-sidenav>
    `;
    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    sidebar.getBoundingClientRect = () =>
      ({ width: 52, height: 600, top: 0, left: 0, right: 52, bottom: 600 }) as DOMRect;

    // Case 1: remainingCapacity === 0 (liveItems fills limit=1) -> encodes 'cache:' cursor.
    const zeroCapPage = await listConversationPage({
      cursor: 'live_1',
      limit: 1,
      account: 'u/0',
    });
    expect(zeroCapPage.items.map((item) => item.id)).toEqual(['live_2']);
    expect(zeroCapPage.liveItemCount).toBe(1);
    expect(zeroCapPage.cursor).toBe('cache:');
    expect(zeroCapPage.status).toBe('ok');

    // Following 'cache:' serves cached-only rows from index 0 and encodes 'cache:<id>'.
    const cachePage1 = await listConversationPage({
      cursor: zeroCapPage.cursor,
      limit: 1,
      account: 'u/0',
    });
    expect(cachePage1.items.map((item) => item.id)).toEqual(['cached_1']);
    expect(cachePage1.cursor).toBe('cache:cached_1');
    expect(cachePage1.status).toBe('ok');

    // Case 2: remainingCapacity > 0 (limit=2 with 1 remaining live row + 2 cachedOnly rows)
    // slices cachedOnly into remaining capacity and encodes 'cache:cached_1'.
    const mixedTailPage = await listConversationPage({
      cursor: 'live_1',
      limit: 2,
      account: 'u/0',
    });
    expect(mixedTailPage.items.map((item) => item.id)).toEqual(['live_2', 'cached_1']);
    expect(mixedTailPage.liveItemCount).toBe(1);
    expect(mixedTailPage.cursor).toBe('cache:cached_1');
    expect(mixedTailPage.status).toBe('ok');
  });

  it('handles post-expansion missing scroller (exhausted vs unavailable) and abort during 250ms expand wait', async () => {
    vi.useFakeTimers();

    const setupCollapsedWithoutScroller = (rows: Array<{ id: string; title: string }>) => {
      document.body.innerHTML = `
        <bard-sidenav class="collapsed">
          <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
          <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
          <div class="chat-history">
            ${rows.map((row) => rowHtml(row.id, row.title)).join('')}
          </div>
        </bard-sidenav>
      `;
      const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
      const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
      const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
      let collapsed = true;
      const rectFor = (width: number, height: number) =>
        ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
      sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
      expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
      closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));
      expandBtn.addEventListener('click', () => {
        collapsed = false;
        sidebar.classList.remove('collapsed');
        expandBtn.hidden = true;
        closeBtn.hidden = false;
      });
      const closeSpy = vi.fn(() => {
        collapsed = true;
        sidebar.classList.add('collapsed');
        expandBtn.hidden = false;
        closeBtn.hidden = true;
      });
      closeBtn.addEventListener('click', closeSpy);
      return { sidebar, closeSpy };
    };

    // Case 1: Post-expansion missing scroller with rendered live rows -> exhausted + reconciles + restores rail.
    mockState.store[CACHE_KEY] = {
      live_1: { id: 'live_1', title: 'Live 1', lastSeen: 3000, account: 'u/0' },
      stale_u0: { id: 'stale_u0', title: 'Stale u0', lastSeen: 2000, account: 'u/0' },
    };
    const withRows = setupCollapsedWithoutScroller([{ id: 'live_1', title: 'Live 1' }]);
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const exhaustedPending = listConversationPage({
      cursor: 'live_1',
      limit: 20,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(300);
    const exhaustedPage = await exhaustedPending;

    expect(exhaustedPage.status).toBe('exhausted');
    expect(exhaustedPage.cursor).toBeNull();
    expect(withRows.closeSpy).toHaveBeenCalledTimes(1);
    expect(withRows.sidebar.classList.contains('collapsed')).toBe(true);
    expect(onComplete).toHaveBeenCalledWith('u/0', ['stale_u0']);

    // Case 2: Post-expansion missing scroller with zero live rows -> unavailable + restores rail without pruning.
    await clearConversationCache();
    mockState.store[CACHE_KEY] = {
      cached_only: { id: 'cached_only', title: 'Cached Only', lastSeen: 2000, account: 'u/0' },
    };
    const emptyRows = setupCollapsedWithoutScroller([{ id: 'live_temp', title: 'Temp' }]);
    const emptyExpandBtn = emptyRows.sidebar.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    )!;
    emptyExpandBtn.addEventListener('click', () => {
      emptyRows.sidebar.querySelector('.chat-history')!.innerHTML = '';
    });
    const onCompleteEmpty = vi.fn();
    setOnCompleteHistoryReconciled(onCompleteEmpty);

    const unavailablePending = listConversationPage({
      cursor: 'live_temp',
      limit: 20,
      account: 'u/0',
    });
    await vi.advanceTimersByTimeAsync(300);
    const unavailablePage = await unavailablePending;

    expect(unavailablePage.items.map((item) => item.id)).toEqual(['cached_only']);
    expect(emptyRows.closeSpy).toHaveBeenCalledTimes(1);
    expect(onCompleteEmpty).not.toHaveBeenCalled();

    // Case 3: Abort during the 250ms post-expand wait -> restores rail immediately and returns empty page.
    const abortCase = setupCollapsedWithoutScroller([{ id: 'live_1', title: 'Live 1' }]);
    const controller = new AbortController();
    const abortPending = listConversationPage({
      cursor: 'live_1',
      limit: 20,
      account: 'u/0',
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(200);
    const abortPage = await abortPending;

    expect(abortPage.items).toEqual([]);
    expect(abortCase.closeSpy).toHaveBeenCalledTimes(1);
    expect(abortCase.sidebar.classList.contains('collapsed')).toBe(true);
  });

  it('covers exhaustion re-confirmation settle/confirm abort, offline, late growth, and timeout branches', async () => {
    vi.useFakeTimers();

    // 1. Late row arrives during the 350ms exhaustion settle delay (before second scroll).
    {
      const { list, scroller } = renderExpandedHistoryWithScroller([
        { id: 'live_1', title: 'Live 1' },
      ]);
      const scrollSpy = vi.fn();
      scroller.addEventListener('scroll', scrollSpy);

      const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
      // Wait past first 2500ms scroll timeout into the 350ms settle window.
      await vi.advanceTimersByTimeAsync(2_600);
      list.insertAdjacentHTML('beforeend', rowHtml('late_settle', 'Late during settle'));
      await vi.advanceTimersByTimeAsync(300);
      const page = await pending;

      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(page.status).toBe('ok');
      expect(page.items.map((item) => item.id)).toEqual(['late_settle']);
    }

    // 2. Goes offline during the 350ms settle delay -> offline with preserved cursor.
    {
      renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
      const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
      await vi.advanceTimersByTimeAsync(2_600);
      setOnline(false);
      await vi.advanceTimersByTimeAsync(300);
      const page = await pending;

      expect(page.status).toBe('offline');
      expect(page.cursor).toBe('live_1');
      setOnline(true);
    }

    // 3. Aborts during the 350ms settle delay -> returns empty page.
    {
      renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
      const controller = new AbortController();
      const pending = listConversationPage({
        cursor: 'live_1',
        limit: 20,
        account: 'u/0',
        signal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(2_600);
      controller.abort();
      await vi.advanceTimersByTimeAsync(300);
      const page = await pending;

      expect(page.items).toEqual([]);
    }

    // 4. Loading indicator appears during the 350ms settle delay -> timeout.
    {
      const { sidebar } = renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
      const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
      await vi.advanceTimersByTimeAsync(2_600);
      sidebar.insertAdjacentHTML(
        'beforeend',
        '<div role="progressbar" class="loading-indicator"></div>',
      );
      await vi.advanceTimersByTimeAsync(300);
      const page = await pending;

      expect(page.status).toBe('timeout');
      expect(page.cursor).toBe('live_1');
    }

    // 5. Goes offline during the 500ms confirmation scroll -> offline.
    {
      const { scroller } = renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
      let scrollCount = 0;
      scroller.addEventListener('scroll', () => {
        scrollCount += 1;
        if (scrollCount === 2) setOnline(false);
      });
      const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
      await vi.advanceTimersByTimeAsync(3_500);
      const page = await pending;

      expect(scrollCount).toBe(2);
      expect(page.status).toBe('offline');
      expect(page.cursor).toBe('live_1');
      setOnline(true);
    }

    // 6. Aborts during the 500ms confirmation scroll -> empty page.
    {
      const { scroller } = renderExpandedHistoryWithScroller([{ id: 'live_1', title: 'Live 1' }]);
      const controller = new AbortController();
      let scrollCount = 0;
      scroller.addEventListener('scroll', () => {
        scrollCount += 1;
        if (scrollCount === 2) controller.abort();
      });
      const pending = listConversationPage({
        cursor: 'live_1',
        limit: 20,
        account: 'u/0',
        signal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(3_500);
      const page = await pending;

      expect(scrollCount).toBe(2);
      expect(page.items).toEqual([]);
    }

    // 7. Loading indicator appears during the 500ms confirmation scroll -> timeout.
    {
      const { sidebar, scroller } = renderExpandedHistoryWithScroller([
        { id: 'live_1', title: 'Live 1' },
      ]);
      let scrollCount = 0;
      scroller.addEventListener('scroll', () => {
        scrollCount += 1;
        if (scrollCount === 2) {
          sidebar.insertAdjacentHTML(
            'beforeend',
            '<div role="progressbar" class="loading-indicator"></div>',
          );
        }
      });
      const pending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
      await vi.advanceTimersByTimeAsync(3_500);
      const page = await pending;

      expect(scrollCount).toBe(2);
      expect(page.status).toBe('timeout');
      expect(page.cursor).toBe('live_1');
    }
  });

  it('postpones a pending rail-restore timer when another older-history page request arrives', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <button type="button" class="side-nav-sparkle-button" aria-expanded="false">Open</button>
        <button type="button" jslog="312264;track:click" aria-expanded="true" hidden>Close</button>
        <div class="chat-history">
          ${rowHtml('live_1', 'Live 1')}
        </div>
        <infinite-scroller></infinite-scroller>
      </bard-sidenav>
    `;
    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const expandBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closeBtn = sidebar.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    const list = sidebar.querySelector<HTMLElement>('.chat-history')!;
    const scroller = sidebar.querySelector<HTMLElement>('infinite-scroller')!;
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });

    let collapsed = true;
    const rectFor = (width: number, height: number) =>
      ({ width, height, top: 8, left: 8, right: 8 + width, bottom: 8 + height }) as DOMRect;
    sidebar.getBoundingClientRect = () => (collapsed ? rectFor(52, 600) : rectFor(288, 600));
    expandBtn.getBoundingClientRect = () => (collapsed ? rectFor(36, 36) : rectFor(0, 0));
    closeBtn.getBoundingClientRect = () => (collapsed ? rectFor(0, 0) : rectFor(36, 36));
    expandBtn.addEventListener('click', () => {
      collapsed = false;
      sidebar.classList.remove('collapsed');
      expandBtn.hidden = true;
      closeBtn.hidden = false;
    });
    const closeSpy = vi.fn(() => {
      collapsed = true;
      sidebar.classList.add('collapsed');
      expandBtn.hidden = false;
      closeBtn.hidden = true;
    });
    closeBtn.addEventListener('click', closeSpy);

    let batch = 0;
    scroller.addEventListener('scroll', () => {
      batch += 1;
      if (batch === 1) list.insertAdjacentHTML('beforeend', rowHtml('live_2', 'Live 2'));
      if (batch === 2) list.insertAdjacentHTML('beforeend', rowHtml('live_3', 'Live 3'));
    });

    // Page 1 expands rail, grows, and schedules a 2500ms rail restore timer.
    const firstPending = listConversationPage({ cursor: 'live_1', limit: 20, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(400);
    const firstPage = await firstPending;
    expect(firstPage.items.map((item) => item.id)).toEqual(['live_2']);
    expect(closeSpy).not.toHaveBeenCalled();

    // Advance 1000ms (still inside the 2500ms restore window) and request the next page.
    await vi.advanceTimersByTimeAsync(1_000);
    const secondPending = listConversationPage({ cursor: 'live_2', limit: 20, account: 'u/0' });
    await vi.advanceTimersByTimeAsync(200);
    const secondPage = await secondPending;
    expect(secondPage.items.map((item) => item.id)).toEqual(['live_3']);
    expect(closeSpy).not.toHaveBeenCalled();

    // After the postponed 2500ms quiet window completes, the rail collapses once.
    await vi.advanceTimersByTimeAsync(2_600);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
