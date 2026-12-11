import { browser } from 'wxt/browser';
import type { ConversationSummary } from '@/types/conversation';

/**
 * Gemini removes its conversation rows from the DOM when the native sidebar is
 * collapsed. Keep the titles the adapter has seen so the organizer can still
 * list history while Gemini's sidebar is a 52px rail.
 */
const CACHE_KEY = 'anexo:gemini-conversation-cache';
const MAX_CACHED = 500;
const FLUSH_DELAY_MS = 800;
const TOUCH_INTERVAL_MS = 60_000;

interface CachedConversation {
  id: string;
  title: string;
  lastSeen: number;
}

type ConversationCache = Record<string, CachedConversation>;

let memory: ConversationCache | null = null;
let loading: Promise<ConversationCache> | null = null;
let flushTimer: number | null = null;
let cacheEpoch = 0;
const forgottenIds = new Set<string>();

function storageArea() {
  try {
    return browser.storage?.local ?? null;
  } catch {
    return null;
  }
}

function isCachedConversation(value: unknown): value is CachedConversation {
  if (value === null || typeof value !== 'object') return false;
  const entry = value as Partial<CachedConversation>;
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.title === 'string' &&
    typeof entry.lastSeen === 'number' &&
    Number.isFinite(entry.lastSeen)
  );
}

function readRecord(raw: unknown): ConversationCache {
  const entries: ConversationCache = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return entries;
  for (const [id, value] of Object.entries(raw)) {
    if (isCachedConversation(value) && value.id === id) entries[id] = value;
  }
  return entries;
}

function prune(entries: ConversationCache): ConversationCache {
  const kept = Object.values(entries)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, MAX_CACHED);
  return Object.fromEntries(kept.map((entry) => [entry.id, entry]));
}

async function loadCache(): Promise<ConversationCache> {
  if (memory) return memory;
  const area = storageArea();
  if (!area) {
    memory = {};
    return memory;
  }
  if (!loading) {
    const epoch = cacheEpoch;
    loading = (async () => {
      try {
        const stored = await area.get(CACHE_KEY);
        const loaded = readRecord(stored?.[CACHE_KEY]);
        if (epoch !== cacheEpoch) return memory ?? {};
        memory = loaded;
      } catch {
        if (epoch !== cacheEpoch) return memory ?? {};
        memory = {};
      }
      return memory;
    })();
  }
  return loading;
}

async function flushCache(): Promise<void> {
  const area = storageArea();
  if (!area || !memory) return;
  const epoch = cacheEpoch;
  const snapshot = { ...memory };
  try {
    const stored = await area.get(CACHE_KEY);
    if (epoch !== cacheEpoch) return;
    const merged = readRecord(stored?.[CACHE_KEY]);
    for (const [id, entry] of Object.entries(snapshot)) {
      const existing = merged[id];
      if (!existing || entry.lastSeen >= existing.lastSeen) merged[id] = entry;
    }
    if (memory) {
      for (const [id, entry] of Object.entries(memory)) {
        const existing = merged[id];
        if (!existing || entry.lastSeen >= existing.lastSeen) merged[id] = entry;
      }
    }
    for (const id of forgottenIds) delete merged[id];
    const pruned = prune(merged);
    if (epoch !== cacheEpoch) return;
    memory = pruned;
    await area.set({ [CACHE_KEY]: pruned });
  } catch {
    // A cache miss is recoverable; never fail a read because storage is unavailable.
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushCache();
  }, FLUSH_DELAY_MS);
}

/** Remember the summaries the adapter just saw. Titles update; no message text is stored. */
export async function rememberConversations(items: readonly ConversationSummary[]): Promise<void> {
  if (items.length === 0 || !storageArea()) return;
  const entries = await loadCache();
  const now = Date.now();
  let changed = false;
  for (const item of items) {
    if (!item.id) continue;
    forgottenIds.delete(item.id);
    const title = item.title.trim();
    const existing = entries[item.id];
    // A collapsed sidebar can render rows without their title text. Never let
    // that blank title replace the one seen while the sidebar was expanded.
    const nextTitle = title || existing?.title || '';
    if (!nextTitle) continue;
    if (!existing || existing.title !== nextTitle || now - existing.lastSeen >= TOUCH_INTERVAL_MS) {
      entries[item.id] = { id: item.id, title: nextTitle, lastSeen: now };
      changed = true;
    }
  }
  if (!changed) return;
  memory = prune(entries);
  scheduleFlush();
}

/** Cached conversations, most recently seen first. */
export async function cachedConversationSummaries(): Promise<ConversationSummary[]> {
  const entries = await loadCache();
  return Object.values(entries)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      createTime: null,
      updateTime: null,
      isArchived: false,
      isStarred: false,
      gizmoId: null,
    }));
}

export function mergeCachedSummaries(
  live: readonly ConversationSummary[],
  cached: readonly ConversationSummary[],
): ConversationSummary[] {
  const cachedById = new Map(cached.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const merged = live.map((item) => {
    seen.add(item.id);
    if (item.title) return item;
    const fallback = cachedById.get(item.id);
    return fallback?.title ? { ...item, title: fallback.title } : item;
  });
  for (const item of cached) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

/** Remove conversations deleted in Gemini from both memory and persisted cache. */
export async function forgetConversations(ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  if (unique.length === 0) return [];
  const entries = await loadCache();
  const removed: string[] = [];
  for (const id of unique) {
    forgottenIds.add(id);
    if (Object.hasOwn(entries, id)) {
      delete entries[id];
      removed.push(id);
    }
  }
  memory = entries;
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flushCache();
  return removed;
}

/** Prune any cached conversation missing from a verified-complete live sidebar list. */
export async function retainConversations(liveIds: ReadonlySet<string>): Promise<string[]> {
  const entries = await loadCache();
  const stale = Object.keys(entries).filter((id) => !liveIds.has(id));
  if (stale.length === 0) return [];
  return forgetConversations(stale);
}

/** Clear the cache with the rest of Anexo's local data. */
export async function clearConversationCache(): Promise<void> {
  cacheEpoch += 1;
  memory = null;
  loading = null;
  forgottenIds.clear();
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  const area = storageArea();
  if (!area) return;
  try {
    await area.remove(CACHE_KEY);
  } catch {
    // The reset already succeeded; a leftover cache is harmless.
  }
}
