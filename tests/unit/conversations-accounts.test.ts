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
  cachedConversationAccount,
  clearConversationCache,
  rememberConversations,
} from '../../src/gemini/conversation-cache';
import {
  listConversations,
  listConversationPage,
  searchConversationPage,
  setOnCompleteHistoryReconciled,
} from '../../src/gemini/conversations';
import type { ConversationSummary } from '../../src/types/conversation';

const CACHE_KEY = 'anexo:gemini-conversation-cache';

function summary(id: string, title: string): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

function setPath(path: string): void {
  history.replaceState({}, '', path);
}

function seedStorage(entries: Record<string, unknown>): void {
  mockState.store[CACHE_KEY] = structuredClone(entries);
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

beforeEach(async () => {
  for (const key of Object.keys(mockState.store)) delete mockState.store[key];
  await clearConversationCache();
  setOnCompleteHistoryReconciled(null);
});

afterEach(async () => {
  setOnCompleteHistoryReconciled(null);
  document.body.innerHTML = '';
  setPath('/');
  await clearConversationCache();
  vi.useRealTimers();
});

describe('account identity on conversation summaries', () => {
  it('tags live sidebar summaries with the current Gemini account', async () => {
    setPath('/u/1/app/cccccccccccccccc');
    renderExpandedSidebar([{ id: 'aaaaaaaaaaaaaaaa', title: 'First chat' }]);

    const items = await listConversations();

    expect(items).toEqual([
      expect.objectContaining({
        id: 'aaaaaaaaaaaaaaaa',
        title: 'First chat',
        account: 'u/1',
      }),
    ]);
    expect(await cachedConversationAccount('aaaaaaaaaaaaaaaa')).toBe('u/1');
  });

  it('scopes listConversationPage cached fallback rows to the active account', async () => {
    await rememberConversations([summary('other', 'Other account chat')], 'u/1');
    setPath('/u/0/app/cccccccccccccccc');
    renderExpandedSidebar([{ id: 'live', title: 'Live chat' }]);

    const page = await listConversationPage();
    const byId = new Map(page.items.map((item) => [item.id, item]));

    expect(byId.get('live')?.account).toBe('u/0');
    expect(byId.has('other')).toBe(false);
    expect(page.items.map((item) => item.id)).toEqual(['live']);
    expect(await cachedConversationAccount('other')).toBe('u/1');
  });

  it('scopes searchConversationPage cached results to the active account', async () => {
    await rememberConversations([summary('mine', 'Beta active chat')], 'u/0');
    await rememberConversations([summary('other', 'Beta account chat')], 'u/1');
    setPath('/u/0/app/cccccccccccccccc');

    const page = await searchConversationPage('beta');

    expect(page.items).toEqual([
      expect.objectContaining({ id: 'mine', title: 'Beta active chat', account: 'u/0' }),
    ]);
  });
});

describe('complete-history reconciliation per account', () => {
  it('prunes only the open account and reports only that account stale ids', async () => {
    const now = Date.now();
    seedStorage({
      live: { id: 'live', title: 'Live chat', lastSeen: now - 1000, account: 'u/0' },
      stale: { id: 'stale', title: 'Deleted A', lastSeen: now - 2000, account: 'u/0' },
      other: { id: 'other', title: 'Kept B', lastSeen: now - 3000, account: 'u/1' },
      legacy: { id: 'legacy', title: 'Legacy', lastSeen: now - 4000 },
    });
    setPath('/u/0/app/live');
    renderExpandedSidebar([{ id: 'live', title: 'Live chat' }]);
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const page = await listConversationPage({ cursor: 'live' });

    expect(onComplete).toHaveBeenCalledTimes(1);
    const [account, staleIds] = onComplete.mock.calls[0] as [string, readonly string[]];
    expect(account).toBe('u/0');
    expect([...staleIds].sort()).toEqual(['stale']);

    expect(page.status).toBe('exhausted');
    expect(page.cursor).toBeNull();
    expect(page.items).toEqual([]);

    // The next read returns only the active account's live row while other accounts and legacy entries survive in cache.
    const merged = await listConversations();
    expect(merged.map((item) => item.id)).toEqual(['live']);
    expect(merged[0]?.account).toBe('u/0');
    expect(await cachedConversationAccount('other')).toBe('u/1');
    expect(await cachedConversationAccount('legacy')).toBeUndefined();
    expect(await cachedConversationAccount('stale')).toBeUndefined();
  });
});
