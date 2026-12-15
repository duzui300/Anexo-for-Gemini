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
  setOnCompleteHistoryReconciled,
} from '../../src/gemini/conversations';

function renderExpandedHistoryWithScroller(): void {
  document.body.innerHTML = `
    <bard-sidenav>
      <div class="conversation" jslog='["c_liveaaaaaaaaaaaa"]'>
        <span class="conversation-title">Live chat</span>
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
}

beforeEach(async () => {
  for (const key of Object.keys(mockState.store)) delete mockState.store[key];
  await clearConversationCache();
  mockState.store['anexo:gemini-conversation-cache'] = {
    older: { id: 'older', title: 'Older chat', lastSeen: 1000 },
  };
  setOnCompleteHistoryReconciled(null);
});

afterEach(async () => {
  setOnCompleteHistoryReconciled(null);
  document.body.innerHTML = '';
  await clearConversationCache();
  vi.useRealTimers();
});

describe('listConversationPage history paging timeout', () => {
  it('does not treat a slow scroll batch as complete history', async () => {
    vi.useFakeTimers();
    renderExpandedHistoryWithScroller();
    const onComplete = vi.fn();
    setOnCompleteHistoryReconciled(onComplete);

    const pending = listConversationPage({ cursor: 'liveaaaaaaaaaaaa' });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_600);
    const page = await pending;

    expect(onComplete).not.toHaveBeenCalled();
    expect(page.items.map((item) => item.id)).toContain('older');
    expect((await cachedConversationSummaries()).map((item) => item.id)).toContain('older');
  });
});
