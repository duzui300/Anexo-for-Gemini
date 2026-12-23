import { browser } from 'wxt/browser';
import type { ConversationRouteKind, ConversationSummary } from '@/types/conversation';
import { currentAccountKey } from './navigation';

/**
 * Gemini removes its conversation rows from the DOM when the native sidebar is
 * collapsed. Keep the titles the adapter has seen so the organizer can still
 * list history while Gemini's sidebar is a 52px rail.
 */
const CACHE_KEY = 'anexo:gemini-conversation-cache';
const MAX_CACHED_PER_ACCOUNT = 500;
const FLUSH_DELAY_MS = 800;
const TOUCH_INTERVAL_MS = 60_000;
const ACCOUNT_KEY = /^(?:default|[ub]\/\d+)$/;

export interface CachedConversationRoute {
  account?: string;
  routeKind?: ConversationRouteKind;
  gemId?: string;
}

interface CachedConversation {
  id: string;
  title: string;
  lastSeen: number;
  /** Absent on entries written before account scoping was introduced. */
  account?: string;
  /** Absent on legacy entries written before route metadata was tracked. */
  routeKind?: ConversationRouteKind;
  /** Gem identifier when `routeKind === 'gem'`. */
  gemId?: string;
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
    Number.isFinite(entry.lastSeen) &&
    (entry.account === undefined || typeof entry.account === 'string') &&
    (entry.routeKind === undefined || typeof entry.routeKind === 'string') &&
    (entry.gemId === undefined || typeof entry.gemId === 'string')
  );
}

function normalizeAccount(account: unknown): string | undefined {
  return typeof account === 'string' && ACCOUNT_KEY.test(account) ? account : undefined;
}

function normalizeRouteKind(routeKind: unknown): ConversationRouteKind | undefined {
  return routeKind === 'app' || routeKind === 'gem' || routeKind === 'share'
    ? routeKind
    : undefined;
}

function normalizeGemId(gemId: unknown): string | undefined {
  return typeof gemId === 'string' && gemId.length > 0 ? gemId : undefined;
}

function readRecord(raw: unknown): ConversationCache {
  const entries: ConversationCache = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return entries;
  for (const [id, value] of Object.entries(raw)) {
    if (!isCachedConversation(value) || value.id !== id) continue;
    const account = normalizeAccount(value.account);
    const routeKind = normalizeRouteKind(value.routeKind);
    const gemId = routeKind === 'gem' ? normalizeGemId(value.gemId) : undefined;
    entries[id] = {
      id: value.id,
      title: value.title,
      lastSeen: value.lastSeen,
      ...(account ? { account } : {}),
      ...(routeKind ? { routeKind } : {}),
      ...(gemId ? { gemId } : {}),
    };
  }
  return entries;
}

/** Cap each account independently so an active account cannot evict another's history. */
function prune(entries: ConversationCache): ConversationCache {
  const groups = new Map<string, CachedConversation[]>();
  for (const entry of Object.values(entries)) {
    const key = entry.account ?? '';
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const kept: CachedConversation[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => b.lastSeen - a.lastSeen);
    kept.push(...group.slice(0, MAX_CACHED_PER_ACCOUNT));
  }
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
export async function rememberConversations(
  items: readonly ConversationSummary[],
  account: string = currentAccountKey(),
): Promise<void> {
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
    // Seeing an entry live proves which account owns it, including legacy rows
    // written before accounts were tracked.
    const itemRouteKind = normalizeRouteKind(item.routeKind);
    const itemGemId = normalizeGemId(item.gizmoId);
    const nextRouteKind = itemRouteKind ?? (itemGemId ? 'gem' : existing?.routeKind);
    const nextGemId = nextRouteKind === 'gem' ? (itemGemId ?? existing?.gemId) : undefined;
    if (
      !existing ||
      existing.title !== nextTitle ||
      existing.account !== account ||
      existing.routeKind !== nextRouteKind ||
      existing.gemId !== nextGemId ||
      now - existing.lastSeen >= TOUCH_INTERVAL_MS
    ) {
      entries[item.id] = {
        id: item.id,
        title: nextTitle,
        lastSeen: now,
        account,
        ...(nextRouteKind ? { routeKind: nextRouteKind } : {}),
        ...(nextGemId ? { gemId: nextGemId } : {}),
      };
      changed = true;
    }
  }
  if (!changed) return;
  memory = prune(entries);
  scheduleFlush();
}

/** Cached conversations, most recently seen first. Optionally scoped to one account. */
export async function cachedConversationSummaries(
  account?: string,
): Promise<ConversationSummary[]> {
  const entries = await loadCache();
  return Object.values(entries)
    .filter((entry) => account === undefined || entry.account === account)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      createTime: null,
      updateTime: entry.lastSeen,
      isArchived: false,
      isStarred: false,
      gizmoId: entry.gemId ?? null,
      ...(entry.account ? { account: entry.account } : {}),
      ...(entry.routeKind ? { routeKind: entry.routeKind } : {}),
    }));
}

/** Account that owns a cached conversation; undefined for legacy or unknown rows. */
export async function cachedConversationAccount(id: string): Promise<string | undefined> {
  if (!id) return undefined;
  const entries = await loadCache();
  return entries[id]?.account;
}

/** Account and route metadata for a cached conversation; undefined for unknown rows. */
export async function cachedConversationRoute(
  id: string,
): Promise<CachedConversationRoute | undefined> {
  if (!id) return undefined;
  const entries = await loadCache();
  const entry = entries[id];
  if (!entry) return undefined;
  return {
    ...(entry.account ? { account: entry.account } : {}),
    ...(entry.routeKind ? { routeKind: entry.routeKind } : {}),
    ...(entry.gemId ? { gemId: entry.gemId } : {}),
  };
}

export function splitLiveAndCachedSummaries(
  live: readonly ConversationSummary[],
  cached: readonly ConversationSummary[],
): { live: ConversationSummary[]; cachedOnly: ConversationSummary[] } {
  const cachedById = new Map(cached.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const hydratedLive = live.map((item) => {
    seen.add(item.id);
    const fallback = cachedById.get(item.id);
    if (!fallback) return item;
    const nextTitle = item.title || fallback.title;
    const nextRouteKind = item.routeKind ?? fallback.routeKind;
    const nextGizmoId =
      item.gizmoId ??
      (nextRouteKind && nextRouteKind !== 'gem' ? null : (fallback.gizmoId ?? null));
    const nextUpdateTime =
      item.updateTime !== null && fallback.updateTime !== null
        ? Math.max(item.updateTime, fallback.updateTime)
        : (item.updateTime ?? fallback.updateTime);
    if (
      nextTitle === item.title &&
      nextRouteKind === item.routeKind &&
      nextGizmoId === item.gizmoId &&
      nextUpdateTime === item.updateTime
    ) {
      return item;
    }
    return {
      ...item,
      title: nextTitle,
      updateTime: nextUpdateTime,
      gizmoId: nextGizmoId,
      ...(nextRouteKind ? { routeKind: nextRouteKind } : {}),
    };
  });
  const cachedOnly: ConversationSummary[] = [];
  for (const item of cached) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    cachedOnly.push(item);
  }
  return { live: hydratedLive, cachedOnly };
}

export function mergeCachedSummaries(
  live: readonly ConversationSummary[],
  cached: readonly ConversationSummary[],
): ConversationSummary[] {
  const { live: hydratedLive, cachedOnly } = splitLiveAndCachedSummaries(live, cached);
  return [...hydratedLive, ...cachedOnly];
}

/**
 * Remove conversations deleted in Gemini from both memory and persisted cache.
 * When an account is given, only that account's entries are deleted; legacy and
 * other-account rows are left untouched.
 */
export async function forgetConversations(
  ids: readonly string[],
  account?: string,
): Promise<string[]> {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  if (unique.length === 0) return [];
  const entries = await loadCache();
  const removed: string[] = [];
  let touched = false;
  for (const id of unique) {
    const existing = entries[id];
    if (account !== undefined && existing?.account !== account) continue;
    touched = true;
    forgottenIds.add(id);
    if (existing) {
      delete entries[id];
      removed.push(id);
    }
  }
  if (!touched) return [];
  memory = entries;
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flushCache();
  return removed;
}

/**
 * Prune cached conversations missing from a verified-complete live sidebar list.
 * Only entries tagged with the same account are candidates; legacy entries and
 * other accounts survive because their sidebar is not the one being reconciled.
 */
export async function retainConversations(
  liveIds: ReadonlySet<string>,
  account: string = currentAccountKey(),
): Promise<string[]> {
  const entries = await loadCache();
  const stale = Object.values(entries)
    .filter((entry) => entry.account === account && !liveIds.has(entry.id))
    .map((entry) => entry.id);
  if (stale.length === 0) return [];
  return forgetConversations(stale, account);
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
