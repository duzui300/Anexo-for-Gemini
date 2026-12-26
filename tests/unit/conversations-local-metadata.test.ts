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

import { createDefaultDb } from '../../src/data/defaults';
import { formatRelativeTimestamp } from '../../src/domain/session-board';
import { groupByTimeBucket } from '../../src/domain/time-buckets';
import {
  cachedConversationSummaries,
  clearConversationCache,
  touchConversationActivity,
} from '../../src/gemini/conversation-cache';
import {
  listConversationPage,
  resetHistoryReveal,
  searchConversationPage,
} from '../../src/gemini/conversations';
import { useDbStore } from '../../src/stores/db-store';

const CACHE_KEY = 'anexo:gemini-conversation-cache';
const NOW = new Date(2026, 9, 24, 15, 30).getTime();

function dayAt(daysAgo: number): number {
  const date = new Date(NOW);
  date.setDate(date.getDate() - daysAgo);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

function seedCache(entries: Record<string, unknown>): void {
  mockState.store[CACHE_KEY] = structuredClone(entries);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const key of Object.keys(mockState.store)) delete mockState.store[key];
  await clearConversationCache();
  resetHistoryReveal();
  document.body.innerHTML = '';
  history.replaceState({}, '', '/u/0/app/today-chat');
  useDbStore.setState({ db: createDefaultDb(NOW), hydrated: true, error: null });
});

afterEach(async () => {
  await clearConversationCache();
  resetHistoryReveal();
  document.body.innerHTML = '';
  history.replaceState({}, '', '/');
  vi.useRealTimers();
});

describe('local recency time bucketing and account scoping', () => {
  it('propagates cached lastActiveAt and newer annotation timestamps into ConversationSummary.updateTime while mapping legacy entries without lastActiveAt to older', async () => {
    seedCache({
      'today-chat': {
        id: 'today-chat',
        title: 'Active today',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(0),
        account: 'u/0',
      },
      'yesterday-chat': {
        id: 'yesterday-chat',
        title: 'Active yesterday',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(1),
        account: 'u/0',
      },
      'week-chat': {
        id: 'week-chat',
        title: 'Active 4 days ago',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(4),
        account: 'u/0',
      },
      'month-chat': {
        id: 'month-chat',
        title: 'Active 14 days ago',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(14),
        account: 'u/0',
      },
      'older-chat': {
        id: 'older-chat',
        title: 'Active 60 days ago',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(60),
        account: 'u/0',
      },
      'legacy-unvisited': {
        id: 'legacy-unvisited',
        title: 'Legacy without lastActiveAt',
        lastSeen: dayAt(0),
        account: 'u/0',
      },
      'annotated-today': {
        id: 'annotated-today',
        title: 'Old chat with fresh note',
        lastSeen: dayAt(50),
        lastActiveAt: dayAt(50),
        account: 'u/0',
      },
      'other-account': {
        id: 'other-account',
        title: 'Other account chat',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(0),
        account: 'u/1',
      },
    });

    const db = createDefaultDb(NOW);
    db.notes['note-fresh'] = {
      id: 'note-fresh',
      conversationId: 'annotated-today',
      messageId: 'm1',
      messageIndex: 0,
      role: 'assistant',
      anchorText: 'snippet',
      text: 'Fresh note written today',
      conversationTitle: 'Old chat with fresh note',
      createdAt: dayAt(0),
      updatedAt: dayAt(0),
      orphaned: false,
    };
    useDbStore.setState({ db, hydrated: true, error: null });

    const page = await listConversationPage({ limit: 20 });

    // Strict account scoping: u/1 chat must not appear in u/0 listing.
    expect(page.items.some((item) => item.id === 'other-account')).toBe(false);
    expect((await cachedConversationSummaries('u/1')).map((item) => item.id)).toEqual([
      'other-account',
    ]);

    // Legacy entries without lastActiveAt have updateTime: null and omit relative timestamp labels.
    const legacySummary = page.items.find((item) => item.id === 'legacy-unvisited');
    expect(legacySummary?.updateTime).toBeNull();
    expect(formatRelativeTimestamp(legacySummary?.updateTime ?? null, 'en-US', NOW)).toBeNull();

    const groups = groupByTimeBucket(page.items, (item) => item.updateTime, NOW);
    expect(
      groups.map((group) => ({
        bucket: group.bucket,
        ids: group.items.map((item) => item.id).sort(),
      })),
    ).toEqual([
      { bucket: 'today', ids: ['annotated-today', 'today-chat'] },
      { bucket: 'yesterday', ids: ['yesterday-chat'] },
      { bucket: 'previousWeek', ids: ['week-chat'] },
      { bucket: 'previousMonth', ids: ['month-chat'] },
      { bucket: 'older', ids: ['legacy-unvisited', 'older-chat'] },
    ]);
  });

  it('keeps non-active chat updateTime stable across passive sidebar fetches after 60s and promotes only touched chats', async () => {
    seedCache({
      'old-chat': {
        id: 'old-chat',
        title: 'Old sidebar chat',
        lastSeen: dayAt(4),
        lastActiveAt: dayAt(4),
        account: 'u/0',
      },
      'unvisited-chat': {
        id: 'unvisited-chat',
        title: 'Never opened chat',
        lastSeen: dayAt(10),
        account: 'u/0',
      },
    });

    document.body.innerHTML = `
      <bard-sidenav>
        <a data-test-id="conversation" href="/u/0/app/old-chat">Old sidebar chat</a>
        <a data-test-id="conversation" href="/u/0/app/unvisited-chat">Never opened chat</a>
      </bard-sidenav>
    `;

    // Advance past TOUCH_INTERVAL_MS (60s) and trigger passive list + search fetches.
    vi.advanceTimersByTime(65_000);
    const listed = await listConversationPage({ limit: 20 });
    expect(listed.items.find((item) => item.id === 'old-chat')?.updateTime).toBe(dayAt(4));
    expect(listed.items.find((item) => item.id === 'unvisited-chat')?.updateTime).toBeNull();

    vi.advanceTimersByTime(65_000);
    const searched = await searchConversationPage('chat');
    expect(searched.items.find((item) => item.id === 'old-chat')?.updateTime).toBe(dayAt(4));
    expect(searched.items.find((item) => item.id === 'unvisited-chat')?.updateTime).toBeNull();

    // Confirmed activity on 'old-chat' promotes only 'old-chat' to today.
    await touchConversationActivity('old-chat', { account: 'u/0' });
    const activeAt = Date.now();
    const afterTouch = await listConversationPage({ limit: 20 });
    expect(afterTouch.items.find((item) => item.id === 'old-chat')?.updateTime).toBe(activeAt);
    expect(afterTouch.items.find((item) => item.id === 'unvisited-chat')?.updateTime).toBeNull();
  });
});

describe('searchConversationPage with local metadata', () => {
  it('matches titles, folder paths, note text, note anchors, and bookmark previews in ranked order and scopes cached results to the active account', async () => {
    seedCache({
      'c-bookmark': {
        id: 'c-bookmark',
        title: 'Alpha thread',
        lastSeen: dayAt(2),
        lastActiveAt: dayAt(2),
        account: 'u/0',
      },
      'c-note': {
        id: 'c-note',
        title: 'Beta thread',
        lastSeen: dayAt(1),
        lastActiveAt: dayAt(1),
        account: 'u/0',
      },
      'c-anchor': {
        id: 'c-anchor',
        title: 'Gamma thread',
        lastSeen: dayAt(1),
        lastActiveAt: dayAt(1),
        account: 'u/0',
      },
      'c-folder': {
        id: 'c-folder',
        title: 'Delta thread',
        lastSeen: dayAt(1),
        lastActiveAt: dayAt(1),
        account: 'u/0',
      },
      'c-title': {
        id: 'c-title',
        title: 'Nebula architecture',
        lastSeen: dayAt(3),
        lastActiveAt: dayAt(3),
        account: 'u/0',
      },
      'c-miss': {
        id: 'c-miss',
        title: 'Unrelated chat',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(0),
        account: 'u/0',
      },
      'c-other-account': {
        id: 'c-other-account',
        title: 'Nebula secret from account 1',
        lastSeen: dayAt(0),
        lastActiveAt: dayAt(0),
        account: 'u/1',
      },
    });

    const db = createDefaultDb(NOW);
    db.folders.f1 = {
      id: 'f1',
      name: 'Nebula Ops',
      color: '#1a73e8',
      parentId: null,
      order: 0,
      createdAt: dayAt(5),
      updatedAt: dayAt(5),
    };
    db.conversationFolders['c-folder'] = 'f1';
    db.notes.n1 = {
      id: 'n1',
      conversationId: 'c-note',
      messageId: 'm1',
      messageIndex: 0,
      role: 'assistant',
      anchorText: 'Plain anchor',
      text: 'Check Nebula latency spikes',
      conversationTitle: 'Beta thread',
      createdAt: dayAt(1),
      updatedAt: dayAt(1),
      orphaned: false,
    };
    db.notes.n2 = {
      id: 'n2',
      conversationId: 'c-anchor',
      messageId: 'm2',
      messageIndex: 1,
      role: 'assistant',
      anchorText: 'Nebula rollout checklist',
      text: 'Keep this handy',
      conversationTitle: 'Gamma thread',
      createdAt: dayAt(1),
      updatedAt: dayAt(1),
      orphaned: false,
    };
    db.bookmarks.b1 = {
      id: 'b1',
      conversationId: 'c-bookmark',
      messageId: 'm3',
      messageIndex: 2,
      role: 'assistant',
      preview: 'Nebula cost breakdown',
      conversationTitle: 'Alpha thread',
      createdAt: dayAt(0),
    };
    useDbStore.setState({ db, hydrated: true, error: null });

    const page = await searchConversationPage('nebula');

    expect(page.items.map((item) => item.id)).toEqual([
      'c-title',
      'c-folder',
      'c-note',
      'c-anchor',
      'c-bookmark',
    ]);
    // Bookmark created today should promote c-bookmark's updateTime from dayAt(2) to dayAt(0).
    expect(page.items.find((item) => item.id === 'c-bookmark')?.updateTime).toBe(dayAt(0));
  });
});
