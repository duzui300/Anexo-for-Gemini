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
import { groupByTimeBucket } from '../../src/domain/time-buckets';
import {
  cachedConversationSummaries,
  clearConversationCache,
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
  it('propagates cached lastSeen and newer annotation timestamps into ConversationSummary.updateTime', async () => {
    seedCache({
      'today-chat': { id: 'today-chat', title: 'Seen today', lastSeen: dayAt(0), account: 'u/0' },
      'yesterday-chat': {
        id: 'yesterday-chat',
        title: 'Seen yesterday',
        lastSeen: dayAt(1),
        account: 'u/0',
      },
      'week-chat': {
        id: 'week-chat',
        title: 'Seen 4 days ago',
        lastSeen: dayAt(4),
        account: 'u/0',
      },
      'month-chat': {
        id: 'month-chat',
        title: 'Seen 14 days ago',
        lastSeen: dayAt(14),
        account: 'u/0',
      },
      'older-chat': {
        id: 'older-chat',
        title: 'Seen 60 days ago',
        lastSeen: dayAt(60),
        account: 'u/0',
      },
      'annotated-today': {
        id: 'annotated-today',
        title: 'Old chat with fresh note',
        lastSeen: dayAt(50),
        account: 'u/0',
      },
      'other-account': {
        id: 'other-account',
        title: 'Other account chat',
        lastSeen: dayAt(0),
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
      { bucket: 'older', ids: ['older-chat'] },
    ]);
  });
});

describe('searchConversationPage with local metadata', () => {
  it('matches titles, folder paths, note text, note anchors, and bookmark previews in ranked order', async () => {
    seedCache({
      'c-bookmark': { id: 'c-bookmark', title: 'Alpha thread', lastSeen: dayAt(2), account: 'u/0' },
      'c-note': { id: 'c-note', title: 'Beta thread', lastSeen: dayAt(1), account: 'u/0' },
      'c-anchor': { id: 'c-anchor', title: 'Gamma thread', lastSeen: dayAt(1), account: 'u/0' },
      'c-folder': { id: 'c-folder', title: 'Delta thread', lastSeen: dayAt(1), account: 'u/0' },
      'c-title': {
        id: 'c-title',
        title: 'Nebula architecture',
        lastSeen: dayAt(3),
        account: 'u/0',
      },
      'c-miss': { id: 'c-miss', title: 'Unrelated chat', lastSeen: dayAt(0), account: 'u/0' },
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
