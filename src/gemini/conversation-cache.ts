import { browser } from 'wxt/browser';
import type { ConversationRouteKind, ConversationSummary } from '@/types/conversation';
import { currentAccountKey } from './navigation';

/**
 * Gemini removes its conversation rows from the DOM when the native sidebar is
 * collapsed. Keep the titles the adapter has seen so the organizer can still
 * list history while Gemini's sidebar is a 52px rail.
 */
export const CACHE_KEY = 'anexo:gemini-conversation-cache';
export const MAX_CACHED_PER_ACCOUNT = 500;
const FLUSH_DELAY_MS = 800;
const TOUCH_INTERVAL_MS = 60_000;
const ACCOUNT_KEY = /^(?:default|[ub]\/\d+)$/;

export interface CachedConversationRoute {
  account?: string;
  routeKind?: ConversationRouteKind;
  gemId?: string;
}

export interface TouchConversationActivityOptions {
  account?: string;
  title?: string;
  routeKind?: ConversationRouteKind;
  gemId?: string | null;
  at?: number;
}

interface CachedConversation {
  id: string;
  title: string;
  lastSeen: number;
  /** Local timestamp of confirmed user activity (open or transcript change). */
  lastActiveAt?: number;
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
let loadToken = 0;
let flushing: Promise<void> | null = null;
let flushTimer: number | null = null;
let cacheEpoch = 0;
let stopStorageSync: (() => void) | null = null;
const pendingUpserts = new Map<string, CachedConversation>();
const pendingDeletes = new Set<string>();

function storageArea() {
  try {
    return browser.storage?.local ?? null;
  } catch {
    return null;
  }
}

function cancelScheduledFlush(): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function resetLocalState(): void {
  cacheEpoch += 1;
  loadToken += 1;
  memory = null;
  loading = null;
  pendingUpserts.clear();
  pendingDeletes.clear();
  cancelScheduledFlush();
}

function mergeCachedEntry(
  existing: CachedConversation | undefined,
  incoming: CachedConversation,
): CachedConversation {
  if (!existing) return incoming;
  const lastActiveAt =
    existing.lastActiveAt !== undefined && incoming.lastActiveAt !== undefined
      ? Math.max(existing.lastActiveAt, incoming.lastActiveAt)
      : (incoming.lastActiveAt ?? existing.lastActiveAt);
  const base = incoming.lastSeen >= existing.lastSeen ? incoming : existing;
  if (base.lastActiveAt === lastActiveAt) return base;
  return {
    ...base,
    ...(lastActiveAt !== undefined ? { lastActiveAt } : {}),
  };
}

function applyPendingDeltas(base: ConversationCache): ConversationCache {
  if (pendingUpserts.size === 0 && pendingDeletes.size === 0) return base;
  const next: ConversationCache = { ...base };
  for (const [id, entry] of pendingUpserts) {
    next[id] = mergeCachedEntry(next[id], entry);
  }
  for (const id of pendingDeletes) delete next[id];
  return prune(next);
}

function handleStorageChange(
  changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
  areaName: string,
): void {
  if (areaName !== 'local' || !(CACHE_KEY in changes)) return;
  const change = changes[CACHE_KEY];
  if (!change) return;
  if (change.newValue === undefined) {
    resetLocalState();
    return;
  }
  const incoming = readRecord(change.newValue);
  memory = applyPendingDeltas(incoming);
  loadToken += 1;
  loading = null;
}

function ensureStorageSync(): void {
  if (stopStorageSync) return;
  let onChanged: typeof browser.storage.onChanged | undefined;
  try {
    onChanged = browser.storage?.onChanged;
  } catch {
    return;
  }
  if (!onChanged?.addListener) return;
  try {
    onChanged.addListener(handleStorageChange);
  } catch {
    return;
  }
  stopStorageSync = () => {
    stopStorageSync = null;
    try {
      browser.storage?.onChanged?.removeListener(handleStorageChange);
    } catch {
      // Extension context may already be invalidated during reload teardown.
    }
  };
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
    (entry.lastActiveAt === undefined ||
      (typeof entry.lastActiveAt === 'number' && Number.isFinite(entry.lastActiveAt))) &&
    (entry.account === undefined || typeof entry.account === 'string') &&
    (entry.routeKind === undefined || typeof entry.routeKind === 'string') &&
    (entry.gemId === undefined || typeof entry.gemId === 'string')
  );
}

function normalizeAccount(account: unknown): string | undefined {
  if (typeof account !== 'string' || !ACCOUNT_KEY.test(account)) return undefined;
  return account === 'default' ? 'u/0' : account;
}

function canonicalAccount(account: string): string {
  return account === 'default' ? 'u/0' : account;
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
    const lastActiveAt =
      typeof value.lastActiveAt === 'number' && Number.isFinite(value.lastActiveAt)
        ? value.lastActiveAt
        : undefined;
    entries[id] = {
      id: value.id,
      title: value.title,
      lastSeen: value.lastSeen,
      ...(lastActiveAt !== undefined ? { lastActiveAt } : {}),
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
  ensureStorageSync();
  if (memory) return memory;
  const area = storageArea();
  if (!area) {
    memory = applyPendingDeltas({});
    return memory;
  }
  if (!loading) {
    const epoch = cacheEpoch;
    const token = ++loadToken;
    loading = (async () => {
      try {
        const stored = await area.get(CACHE_KEY);
        const loaded = readRecord(stored?.[CACHE_KEY]);
        if (epoch !== cacheEpoch || token !== loadToken) return memory ?? {};
        memory = applyPendingDeltas(loaded);
      } catch {
        if (epoch !== cacheEpoch || token !== loadToken) return memory ?? {};
        memory = applyPendingDeltas({});
      } finally {
        if (token === loadToken) loading = null;
      }
      return memory;
    })();
  }
  return loading;
}

async function runFlush(): Promise<void> {
  const area = storageArea();
  if (!area) return;
  if (pendingUpserts.size === 0 && pendingDeletes.size === 0) return;
  const epoch = cacheEpoch;
  const upsertBatch = new Map(pendingUpserts);
  const deleteBatch = new Set(pendingDeletes);
  try {
    const stored = await area.get(CACHE_KEY);
    if (epoch !== cacheEpoch) return;
    const merged = readRecord(stored?.[CACHE_KEY]);
    for (const [id, entry] of upsertBatch) {
      merged[id] = mergeCachedEntry(merged[id], entry);
    }
    for (const id of deleteBatch) delete merged[id];
    const pruned = prune(merged);
    if (epoch !== cacheEpoch) return;
    await area.set({ [CACHE_KEY]: pruned });
    if (epoch !== cacheEpoch) return;
    for (const [id, entry] of upsertBatch) {
      if (pendingUpserts.get(id) === entry) pendingUpserts.delete(id);
    }
    for (const id of deleteBatch) pendingDeletes.delete(id);
    memory = applyPendingDeltas(pruned);
    if (pendingUpserts.size > 0 || pendingDeletes.size > 0) scheduleFlush();
  } catch {
    // A cache miss is recoverable; never fail a read because storage is unavailable.
  }
}

async function flushCache(): Promise<void> {
  while (flushing) {
    await flushing;
  }
  if (pendingUpserts.size === 0 && pendingDeletes.size === 0) return;
  const run = runFlush();
  flushing = run;
  try {
    await run;
  } finally {
    if (flushing === run) flushing = null;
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
  const scopedAccount = canonicalAccount(account);
  const entries = await loadCache();
  const now = Date.now();
  let changed = false;
  for (const item of items) {
    if (!item.id) continue;
    pendingDeletes.delete(item.id);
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
      existing.account !== scopedAccount ||
      existing.routeKind !== nextRouteKind ||
      existing.gemId !== nextGemId ||
      now - existing.lastSeen >= TOUCH_INTERVAL_MS
    ) {
      const nextEntry: CachedConversation = {
        id: item.id,
        title: nextTitle,
        lastSeen: now,
        ...(existing?.lastActiveAt !== undefined ? { lastActiveAt: existing.lastActiveAt } : {}),
        account: scopedAccount,
        ...(nextRouteKind ? { routeKind: nextRouteKind } : {}),
        ...(nextGemId ? { gemId: nextGemId } : {}),
      };
      entries[item.id] = nextEntry;
      pendingUpserts.set(item.id, nextEntry);
      changed = true;
    }
  }
  if (!changed) return;
  memory = prune(entries);
  scheduleFlush();
}

/**
 * Record confirmed user activity (opening a conversation or active transcript
 * changes) without letting passive sidebar scrapes overwrite recency buckets.
 * Repeated calls for the same conversation within FLUSH_DELAY_MS are throttled.
 */
export async function touchConversationActivity(
  id: string,
  options: TouchConversationActivityOptions = {},
): Promise<void> {
  if (!id || !storageArea()) return;
  const scopedAccount = canonicalAccount(options.account ?? currentAccountKey());
  const entries = await loadCache();
  const now = options.at !== undefined && Number.isFinite(options.at) ? options.at : Date.now();
  const existing = entries[id];
  const trimmedTitle = options.title?.trim() ?? '';
  const nextTitle = existing?.title || trimmedTitle;
  const itemRouteKind = normalizeRouteKind(options.routeKind);
  const itemGemId = normalizeGemId(options.gemId);
  const nextRouteKind = itemRouteKind ?? (itemGemId ? 'gem' : existing?.routeKind);
  const nextGemId = nextRouteKind === 'gem' ? (itemGemId ?? existing?.gemId) : undefined;

  if (
    existing &&
    existing.lastActiveAt !== undefined &&
    now - existing.lastActiveAt < FLUSH_DELAY_MS &&
    existing.account === scopedAccount &&
    existing.routeKind === nextRouteKind &&
    existing.gemId === nextGemId &&
    existing.title === nextTitle
  ) {
    return;
  }

  pendingDeletes.delete(id);
  const nextLastActiveAt =
    existing?.lastActiveAt !== undefined ? Math.max(existing.lastActiveAt, now) : now;
  const nextEntry: CachedConversation = {
    id,
    title: nextTitle,
    lastSeen: Math.max(existing?.lastSeen ?? 0, now),
    lastActiveAt: nextLastActiveAt,
    account: scopedAccount,
    ...(nextRouteKind ? { routeKind: nextRouteKind } : {}),
    ...(nextGemId ? { gemId: nextGemId } : {}),
  };
  entries[id] = nextEntry;
  pendingUpserts.set(id, nextEntry);
  memory = prune(entries);
  scheduleFlush();
}

/** Cached conversations, most recently seen first. Optionally scoped to one account. */
export async function cachedConversationSummaries(
  account?: string,
): Promise<ConversationSummary[]> {
  const entries = await loadCache();
  const targetAccount = account === undefined ? undefined : canonicalAccount(account);
  return Object.values(entries)
    .filter((entry) => targetAccount === undefined || entry.account === targetAccount)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      createTime: null,
      updateTime: entry.lastActiveAt ?? null,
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
  const targetAccount = account === undefined ? undefined : canonicalAccount(account);
  const entries = await loadCache();
  const removed: string[] = [];
  let touched = false;
  for (const id of unique) {
    const existing = entries[id];
    if (targetAccount !== undefined && existing?.account !== targetAccount) continue;
    touched = true;
    pendingUpserts.delete(id);
    pendingDeletes.add(id);
    if (existing) {
      delete entries[id];
      removed.push(id);
    }
  }
  if (!touched) return [];
  memory = entries;
  cancelScheduledFlush();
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
  const targetAccount = canonicalAccount(account);
  const entries = await loadCache();
  const stale = Object.values(entries)
    .filter((entry) => entry.account === targetAccount && !liveIds.has(entry.id))
    .map((entry) => entry.id);
  if (stale.length === 0) return [];
  return forgetConversations(stale, targetAccount);
}

/** Clear the cache with the rest of Anexo's local data. */
export async function clearConversationCache(): Promise<void> {
  resetLocalState();
  const area = storageArea();
  if (!area) return;
  try {
    await area.remove(CACHE_KEY);
  } catch {
    // The reset already succeeded; a leftover cache is harmless.
  }
}
