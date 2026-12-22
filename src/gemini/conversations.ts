import type { MessageRole } from '@/data/schema';
import type {
  BackendStatus,
  ConversationDetail,
  ConversationMessage,
  ConversationSummary,
} from '@/types/conversation';
import {
  cachedConversationSummaries,
  mergeCachedSummaries,
  rememberConversations,
  retainConversations,
} from './conversation-cache';
import { currentAccountKey } from './navigation';
import { setParsedHistoryRows } from './history-status';
import {
  getConversationId,
  getMessageId,
  getMessageNodes,
  getMessageRole,
  getMessageText,
  MESSAGE_SELECTOR,
  USER_MESSAGE_SELECTOR,
} from './selectors';

/**
 * Kept for UI error mapping compatibility. The DOM adapter does not currently
 * call a site API, so this error is not thrown by the functions below.
 */
export class GeminiApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GeminiApiError';
    this.status = status;
  }
}

export interface ConversationPage {
  items: ConversationSummary[];
  total: number | null;
  offset: number;
  limit: number;
  cursor: string | null;
}

export interface ConversationListOptions {
  limit?: number;
  offset?: number;
  /** Id of the last item already returned; the next page starts after it. */
  cursor?: string | null;
  archived?: boolean;
  /** Target account key for this read; defaults to currentAccountKey(). */
  account?: string;
  /** Abort signal forwarded from React Query to cancel stale reads. */
  signal?: AbortSignal;
}

export interface ConversationSearchOptions {
  /** Target account key for this read; defaults to currentAccountKey(). */
  account?: string;
  /** Abort signal forwarded from React Query to cancel stale reads. */
  signal?: AbortSignal;
}

/**
 * Current Gemini renders history rows as `div.conversation` (or the older
 * `[data-test-id="conversation"]`) with the conversation id in `jslog`; the row
 * is a button, not a link. Older builds rendered `a[href*="/app/"]` rows, so
 * anchors remain a fallback for those and for Gem conversations.
 */
const HISTORY_ROW_SELECTOR =
  '.conversation, [data-test-id="conversation"], [data-testid="conversation"]';
const HISTORY_ANCHOR_SELECTOR = 'a[href*="/app/"], a[href*="/gem/"]';
const SIDEBAR_EXPAND_SELECTOR = 'button.side-nav-sparkle-button';
const SIDEBAR_CLOSE_JSLOG = '312264';
const HISTORY_REVEAL_TIMEOUT_MS = 5_000;
const HISTORY_REVEAL_POLL_MS = 50;
const HISTORY_SCROLL_TIMEOUT_MS = 2_500;
const HISTORY_SCROLL_SETTLE_MS = 2_500;
const SIDEBAR_EXPANDED_MIN_WIDTH = 100;
const ROW_TITLE_SELECTORS = [
  '.conversation-title',
  '.title-text',
  '[data-test-id="conversation-title"]',
  '[data-testid="conversation-title"]',
  '.conversation-title-text',
  '.gds-label-l',
  '[mat-line]',
  'h3',
];

function summaryFor(id: string, title: string): ConversationSummary {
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

/** Live rows belong to the account open when the read started. */
function withAccount(
  items: readonly ConversationSummary[],
  account: string,
): ConversationSummary[] {
  return items.map((item) => ({ ...item, account }));
}

function titleFromElement(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Every rendered sidebar, or the whole document when the shell is missing. */
function sidebarScopes(): ParentNode[] {
  const sidebars = Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav'));
  return sidebars.length > 0 ? sidebars : [document];
}

function conversationIdFromHref(element: Element | null): string | null {
  const href = element?.getAttribute('href');
  if (!href) return null;
  try {
    return getConversationId(new URL(href, location.href).href);
  } catch {
    return null;
  }
}

/** `jslog='["c_<id>",...]'` on current rows, with a bare-hex fallback. */
function conversationIdFromJslog(row: Element): string | null {
  const jslog = row.getAttribute('jslog');
  if (!jslog) return null;
  const prefixed = jslog.match(/(?:^|[^a-z0-9])c_([a-z0-9_-]+)/i);
  if (prefixed?.[1]) return prefixed[1];
  const quoted = jslog.match(/"([a-f0-9]{8,})"/i);
  return quoted?.[1] ?? null;
}

function rowConversationId(row: Element): string | null {
  // The id can sit on the row, on a nested wrapper, or in a link. Gemini's
  // frontends differ, so check the row and its first id-bearing descendant.
  const sources: Element[] = [row];
  const nested = row.querySelector(
    '[data-conversation-id], [jslog*="c_"], a[href*="/app/"], a[href*="/gem/"]',
  );
  if (nested) sources.push(nested);

  for (const source of sources) {
    // Collapsed rows keep the id in data-conversation-id even when jslog is empty.
    const dataId = source.getAttribute('data-conversation-id')?.replace(/^c_/, '');
    if (dataId) return dataId;
    const fromJslog = conversationIdFromJslog(source);
    if (fromJslog) return fromJslog;
    const anchor = source.matches('a[href]') ? source : source.querySelector('a[href]');
    const fromHref = conversationIdFromHref(anchor);
    if (fromHref) return fromHref;
  }
  return null;
}

function rowTitle(row: Element): string {
  for (const selector of ROW_TITLE_SELECTORS) {
    const title = titleFromElement(row.querySelector(selector));
    if (title) return title;
  }
  const ariaLabel = row.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;
  return titleFromElement(row);
}

function addSummary(
  items: ConversationSummary[],
  seen: Set<string>,
  id: string | null,
  title: string,
): void {
  if (!id || seen.has(id)) return;
  seen.add(id);
  items.push(summaryFor(id, title));
}

/** Unique rendered history rows in DOM order. `/app` and `/app/` are new chats. */
function scrapeSidebarItems(): ConversationSummary[] {
  const items: ConversationSummary[] = [];
  const seen = new Set<string>();

  for (const scope of sidebarScopes()) {
    for (const row of scope.querySelectorAll<HTMLElement>(HISTORY_ROW_SELECTOR)) {
      addSummary(items, seen, rowConversationId(row), rowTitle(row));
    }
    // Gemini's row wrapper changes between frontends; the id attribute does not.
    for (const logged of scope.querySelectorAll<HTMLElement>(
      '[jslog*="c_"], [data-conversation-id]',
    )) {
      if (logged.closest(HISTORY_ROW_SELECTOR)) continue;
      const dataId = logged.getAttribute('data-conversation-id')?.replace(/^c_/, '');
      addSummary(items, seen, dataId || conversationIdFromJslog(logged), rowTitle(logged));
    }
    for (const anchor of scope.querySelectorAll<HTMLAnchorElement>(HISTORY_ANCHOR_SELECTOR)) {
      // Rows already read above; this covers older UIs without a row wrapper.
      if (anchor.closest(HISTORY_ROW_SELECTOR)) continue;
      addSummary(items, seen, conversationIdFromHref(anchor), titleFromElement(anchor));
    }
  }

  setParsedHistoryRows(items.length);
  return items;
}

function isVisibleElement(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Gemini keeps its history rows out of the DOM while the native sidebar loads
 * collapsed (the 52px rail). The collapse state lives in Gemini's own storage,
 * so this only reports whether a sidebar is collapsed right now.
 */
function collapsedSidebar(): HTMLElement | null {
  const sidebars = Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav'));
  return (
    sidebars.find(
      (sidebar) =>
        sidebar.classList.contains('collapsed') ||
        sidebar.getBoundingClientRect().width < SIDEBAR_EXPANDED_MIN_WIDTH,
    ) ?? null
  );
}

/**
 * Gemini's header toggle carries `aria-expanded` in every locale we have seen;
 * the top-left bound keeps menus and other expanders out.
 */
function headerToggle(expanded: boolean): HTMLElement | null {
  const state = String(expanded);
  const toggles = Array.from(document.querySelectorAll<HTMLElement>('button[aria-expanded]'));
  for (const toggle of toggles) {
    if (toggle.getAttribute('aria-expanded') !== state || !isVisibleElement(toggle)) continue;
    const rect = toggle.getBoundingClientRect();
    if (rect.x < 320 && rect.y < 80) return toggle;
  }
  return null;
}

function sidebarExpandButton(): HTMLElement | null {
  return (
    headerToggle(false) ??
    Array.from(document.querySelectorAll<HTMLElement>(SIDEBAR_EXPAND_SELECTOR)).find(
      isVisibleElement,
    ) ??
    null
  );
}

function sidebarCollapseButton(): HTMLElement | null {
  return (
    headerToggle(true) ??
    Array.from(
      document.querySelectorAll<HTMLElement>(`button[jslog^="${SIDEBAR_CLOSE_JSLOG}"]`),
    ).find(isVisibleElement) ??
    null
  );
}

function waitForHistoryRows(guard?: ReadGuard): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + HISTORY_REVEAL_TIMEOUT_MS;
    let timer: number | null = null;
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      guard?.signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish(false);
    if (guard?.signal) {
      if (guard.signal.aborted) {
        finish(false);
        return;
      }
      guard.signal.addEventListener('abort', onAbort, { once: true });
    }
    const check = () => {
      if (guard && !isReadValid(guard)) {
        finish(false);
        return;
      }
      if (scrapeSidebarItems().length > 0) {
        finish(true);
        return;
      }
      if (Date.now() >= deadline) {
        finish(false);
        return;
      }
      timer = window.setTimeout(check, HISTORY_REVEAL_POLL_MS);
    };
    check();
  });
}

let railRestoreTimer: number | null = null;
let railExpandedByAnexo = false;

function expandRailForHistory(): boolean {
  if (!collapsedSidebar()) return false;
  const expand = sidebarExpandButton();
  if (!expand) return false;
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  expand.click();
  railExpandedByAnexo = true;
  return true;
}

function restoreRailNow(): void {
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  if (!railExpandedByAnexo) return;
  railExpandedByAnexo = false;
  sidebarCollapseButton()?.click();
}

function restoreRailSoon(delayMs: number): void {
  if (!railExpandedByAnexo) return;
  if (railRestoreTimer !== null) window.clearTimeout(railRestoreTimer);
  railRestoreTimer = window.setTimeout(() => {
    railRestoreTimer = null;
    restoreRailNow();
  }, delayMs);
}

/**
 * Gemini drops every history row while the native sidebar is collapsed, so the
 * organizer would show nothing on a fresh load. Expand the sidebar just long
 * enough to read the rows, then put it back the way the user had it. Rows stay
 * mounted after the collapse, so one successful attempt per page load is enough.
 * Returns false only when the shell is not ready, letting a later query retry.
 */
async function revealSidebarHistory(guard?: ReadGuard): Promise<boolean> {
  if (guard && !isReadValid(guard)) return false;
  const sidebars = Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav'));
  if (sidebars.length === 0) return false;
  if (!collapsedSidebar()) return true;
  if (!expandRailForHistory()) return false;
  const found = await waitForHistoryRows(guard);
  if (guard && !isReadValid(guard)) {
    restoreRailNow();
    return false;
  }
  const expanded = !collapsedSidebar();
  // The click did not expand anything; do not touch whatever else it opened.
  if (!found && !expanded) {
    railExpandedByAnexo = false;
    return true;
  }
  if (found) {
    // Let the expansion finish so the close control is mounted.
    await new Promise((resolve) => window.setTimeout(resolve, 120));
  }
  restoreRailNow();
  return !guard || isReadValid(guard);
}

/** The native history list Gemini scrolls to render older rows. */
function nativeHistoryScroller(): HTMLElement | null {
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav');
  if (!sidebar) return null;
  const direct = sidebar.querySelector<HTMLElement>('infinite-scroller');
  if (direct && direct.scrollHeight > direct.clientHeight + 20) return direct;
  for (const element of sidebar.querySelectorAll<HTMLElement>('*')) {
    if (element.clientHeight > 80 && element.scrollHeight > element.clientHeight + 20) {
      return element;
    }
  }
  return null;
}

function waitForMoreHistoryRows(previous: number, guard?: ReadGuard): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + HISTORY_SCROLL_TIMEOUT_MS;
    let timer: number | null = null;
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      guard?.signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish(false);
    if (guard?.signal) {
      if (guard.signal.aborted) {
        finish(false);
        return;
      }
      guard.signal.addEventListener('abort', onAbort, { once: true });
    }
    const check = () => {
      if (guard && !isReadValid(guard)) {
        finish(false);
        return;
      }
      if (scrapeSidebarItems().length > previous) {
        finish(true);
        return;
      }
      if (Date.now() >= deadline) {
        finish(false);
        return;
      }
      timer = window.setTimeout(check, HISTORY_REVEAL_POLL_MS);
    };
    check();
  });
}

type OlderHistoryResult = 'grew' | 'exhausted' | 'unavailable';

/**
 * Gemini renders its history in batches of about twenty rows and appends the
 * next batch when its own list reaches the bottom. Scroll that list so the next
 * Anexo page can read the older conversations. One batch per call lets the
 * organizer's sentinel page naturally instead of blocking on the whole history.
 */
async function loadOlderHistory(guard?: ReadGuard): Promise<OlderHistoryResult> {
  if (guard && !isReadValid(guard)) return 'unavailable';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'unavailable';
  // A batch is in flight; postpone any pending restore of the native rail.
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  let scroller = nativeHistoryScroller();
  if (!scroller) {
    if (!expandRailForHistory()) {
      const expanded = document.querySelector('bard-sidenav') !== null && !collapsedSidebar();
      return expanded && scrapeSidebarItems().length > 0 ? 'exhausted' : 'unavailable';
    }
    await new Promise((resolve) => window.setTimeout(resolve, 250));
    if (guard && !isReadValid(guard)) {
      restoreRailSoon(0);
      return 'unavailable';
    }
    scroller = nativeHistoryScroller();
    if (!scroller) {
      const expanded = !collapsedSidebar() && scrapeSidebarItems().length > 0;
      // Nothing scrollable here; do not leave the rail expanded.
      restoreRailSoon(0);
      return expanded ? 'exhausted' : 'unavailable';
    }
  }
  const previous = scrapeSidebarItems().length;
  nativeHistoryGrowingDepth += 1;
  let grew: boolean;
  try {
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    grew = await waitForMoreHistoryRows(previous, guard);
    if (grew && (!guard || isReadValid(guard))) nativeHistoryGrowthUntil = Date.now() + 2_000;
  } finally {
    nativeHistoryGrowingDepth = Math.max(0, nativeHistoryGrowingDepth - 1);
  }
  if (guard && !isReadValid(guard)) {
    restoreRailSoon(0);
    return 'unavailable';
  }
  // Keep the rail open while the user pages through history, then restore the
  // collapsed state after a quiet moment.
  if (railExpandedByAnexo) restoreRailSoon(HISTORY_SCROLL_SETTLE_MS);
  if (grew) return 'grew';
  // A scroll timeout cannot prove Gemini has no more rows; a slow batch must
  // not trigger complete-history pruning of cached conversations or folders.
  return 'unavailable';
}

let accountEpoch = 0;
let trackedAccount: string | null = null;
let deferredBaseline: { account: string; ids: ReadonlySet<string> } | null = null;
let revealAttempted = false;
let nativeHistoryGrowingDepth = 0;
let nativeHistoryGrowthUntil = 0;
let onCompleteHistoryReconciled: ((account: string, staleIds: readonly string[]) => void) | null =
  null;

interface ReadGuard {
  account: string;
  epoch: number;
  signal?: AbortSignal;
}

/**
 * Sync the monotonic account epoch with the active account key, incrementing
 * whenever the account changes. Optionally records the outgoing account's
 * sidebar row ids so a pre-swap live scrape does not tag them under the new
 * account.
 */
export function syncAccountEpoch(
  account: string = currentAccountKey(),
  previousBaselineIds?: readonly string[],
): number {
  if (trackedAccount === null) {
    trackedAccount = account;
  } else if (trackedAccount !== account) {
    trackedAccount = account;
    accountEpoch += 1;
    deferredBaseline =
      previousBaselineIds && previousBaselineIds.length > 0
        ? { account, ids: new Set(previousBaselineIds) }
        : null;
  }
  return accountEpoch;
}

/** Current monotonic account epoch after syncing with the active location. */
export function getAccountEpoch(): number {
  return syncAccountEpoch();
}

function isReadValid(guard: ReadGuard): boolean {
  if (guard.signal?.aborted) return false;
  const activeAccount = currentAccountKey();
  const activeEpoch = syncAccountEpoch(activeAccount);
  return activeAccount === guard.account && activeEpoch === guard.epoch;
}

function sameIdSet(expected: ReadonlySet<string>, actual: readonly string[]): boolean {
  return (
    expected.size > 0 && actual.length === expected.size && actual.every((id) => expected.has(id))
  );
}

function isDeferredPostSwitchScrape(account: string): boolean {
  if (!deferredBaseline) return false;
  if (deferredBaseline.account !== account) {
    deferredBaseline = null;
    return false;
  }
  const sidebarIds = scrapeSidebarItems().map((item) => item.id);
  if (sameIdSet(deferredBaseline.ids, sidebarIds)) return true;
  deferredBaseline = null;
  return false;
}

function emptyPage(offset: number, limit: number): ConversationPage {
  return { items: [], total: 0, offset, limit, cursor: null };
}

/**
 * Subscribe to complete-history reconciliation when native paging reaches the
 * end. The adapter reports the account it reconciled plus the cached ids it
 * pruned; other accounts are never part of this list.
 */
export function setOnCompleteHistoryReconciled(
  listener: ((account: string, staleIds: readonly string[]) => void) | null,
): void {
  onCompleteHistoryReconciled = listener;
}

export interface SidebarSnapshot {
  ids: string[];
  signature: string;
  collapsed: boolean;
  hasSidebar: boolean;
}

/** Single-pass view of rendered sidebar rows and collapse state. */
export function getSidebarSnapshot(): SidebarSnapshot {
  const items = scrapeSidebarItems();
  const hasSidebar = document.querySelector('bard-sidenav') !== null;
  return {
    ids: items.map((item) => item.id),
    signature: items.map((item) => `${item.id}:${item.title}`).join('|'),
    collapsed: hasSidebar ? collapsedSidebar() !== null : false,
    hasSidebar,
  };
}

/**
 * Detect a single conversation removed from an expanded native sidebar.
 * Ignores collapsed sidebars, multi-row shrinks, bulk DOM clears, and disjoint account switches.
 */
export function detectRemovedSidebarIds(
  previousIds: readonly string[],
  currentIds: readonly string[],
  collapsed: boolean,
): string[] {
  if (collapsed || previousIds.length === 0) return [];
  const currentSet = new Set(currentIds);
  const removed = previousIds.filter((id) => !currentSet.has(id));
  if (removed.length !== 1) return [];
  if (currentIds.length === 0) {
    return removed;
  }
  if (!previousIds.some((id) => currentSet.has(id))) {
    return [];
  }
  return removed;
}

/**
 * True while Anexo is scrolling Gemini's history and briefly afterward. The
 * lifecycle observer must not invalidate the index then, or the refetch would
 * reset the pages the user just paged in.
 */
export function isNativeHistoryGrowing(): boolean {
  return nativeHistoryGrowingDepth > 0 || Date.now() < nativeHistoryGrowthUntil;
}

/** Let the next index read try Gemini's native sidebar again. */
export function resetHistoryReveal(): void {
  revealAttempted = false;
  restoreRailSoon(0);
}

/** Cheap identity for the rendered history, used to invalidate the index. */
export function getSidebarConversationSignature(): string {
  return getSidebarSnapshot().signature;
}

function firstUserQueryText(maxChars: number): string | null {
  const node = document.querySelector<HTMLElement>(USER_MESSAGE_SELECTOR);
  if (!node) return null;
  const text = getMessageText(node).replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text.slice(0, maxChars) : null;
}

function currentConversationTitle(id: string, items: ConversationSummary[]): string {
  const listed = items.find((item) => item.id === id);
  if (listed?.title) return listed.title;
  return firstUserQueryText(80) ?? document.title;
}

/**
 * Scraped history plus the conversation currently on screen. Gemini exposes no
 * list API without its internal RPC token, so the adapter can only show what
 * the sidebar and the active transcript render.
 */
function collectConversationSummaries(): ConversationSummary[] {
  const items = scrapeSidebarItems();
  const currentId = getConversationId();
  if (
    currentId &&
    !items.some((item) => item.id === currentId) &&
    document.querySelector(MESSAGE_SELECTOR) !== null
  ) {
    items.unshift(summaryFor(currentId, currentConversationTitle(currentId, items)));
  }
  return items;
}

/**
 * The sync view of history, plus one attempt to expand Gemini's collapsed
 * native sidebar so its rows can be read. Cached titles cover later loads.
 */
async function collectLiveSummaries(guard?: ReadGuard): Promise<ConversationSummary[]> {
  const initial = collectConversationSummaries();
  // The active transcript adds one summary even when the sidebar shows none,
  // so decide on the rendered sidebar rows alone.
  if (scrapeSidebarItems().length > 0 || revealAttempted) return initial;
  if (guard && !isReadValid(guard)) return [];
  if ((await revealSidebarHistory(guard)) && (!guard || isReadValid(guard))) {
    revealAttempted = true;
  }
  if (guard && !isReadValid(guard)) return [];
  return collectConversationSummaries();
}

export async function listConversationPage(
  options: ConversationListOptions = {},
): Promise<ConversationPage> {
  const limit = options.limit ?? 20;
  const startOffset = options.offset ?? 0;
  const activeAccount = currentAccountKey();
  const startEpoch = syncAccountEpoch(activeAccount);
  const account = options.account ?? activeAccount;
  const guard: ReadGuard = { account, epoch: startEpoch, signal: options.signal };
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);

  const hasSidebar = document.querySelector('bard-sidenav') !== null;
  const liveRaw = await collectLiveSummaries(guard);
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);

  let live = withAccount(liveRaw, account);
  let loadedMore = false;
  let historyExhausted = false;
  if ((startOffset > 0 || options.cursor) && hasSidebar) {
    // A page beyond the current snapshot asks Gemini's own list for older rows.
    const older = await loadOlderHistory(guard);
    if (!isReadValid(guard)) return emptyPage(startOffset, limit);
    loadedMore = older === 'grew';
    historyExhausted = older === 'exhausted';
    if (loadedMore || historyExhausted) {
      live = withAccount(collectConversationSummaries(), account);
    }
  }
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);

  const deferred = isDeferredPostSwitchScrape(account);
  if (!deferred) {
    await rememberConversations(live, account);
    if (!isReadValid(guard)) return emptyPage(startOffset, limit);
    if (historyExhausted && live.length > 0) {
      const liveIds = new Set(live.map((item) => item.id));
      const staleIds = await retainConversations(liveIds, account);
      if (!isReadValid(guard)) return emptyPage(startOffset, limit);
      onCompleteHistoryReconciled?.(account, staleIds);
    }
  }

  const cached = await cachedConversationSummaries();
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);
  const all = mergeCachedSummaries(deferred ? [] : live, cached);
  // The id cursor survives Gemini re-ordering its list between page requests.
  let start = startOffset;
  if (options.cursor) {
    const index = all.findIndex((item) => item.id === options.cursor);
    // A vanished cursor means the list is gone or reset; treat it as the end.
    start = index >= 0 ? index + 1 : all.length;
  }
  const items = all.slice(start, start + limit);
  const hasMoreItems = start + items.length < all.length;
  const hasMore = items.length > 0 && (hasMoreItems || loadedMore || (start === 0 && hasSidebar));
  const cursor = hasMore ? (items[items.length - 1]?.id ?? null) : null;
  return {
    items,
    total: all.length,
    offset: start,
    limit,
    cursor,
  };
}

export async function listConversations(
  options: ConversationListOptions = {},
): Promise<ConversationSummary[]> {
  return (await listConversationPage(options)).items;
}

export async function searchConversationPage(
  query: string,
  _cursor?: string | null,
  options: ConversationSearchOptions = {},
): Promise<ConversationPage> {
  const needle = query.trim().toLowerCase();
  const activeAccount = currentAccountKey();
  const startEpoch = syncAccountEpoch(activeAccount);
  const account = options.account ?? activeAccount;
  const guard: ReadGuard = { account, epoch: startEpoch, signal: options.signal };
  if (!isReadValid(guard)) return emptyPage(0, 0);

  const liveRaw = await collectLiveSummaries(guard);
  if (!isReadValid(guard)) return emptyPage(0, 0);

  const live = withAccount(liveRaw, account);
  const deferred = isDeferredPostSwitchScrape(account);
  if (!deferred) {
    await rememberConversations(live, account);
    if (!isReadValid(guard)) return emptyPage(0, 0);
  }
  const cached = await cachedConversationSummaries();
  if (!isReadValid(guard)) return emptyPage(0, 0);
  const all = mergeCachedSummaries(deferred ? [] : live, cached);
  const items = all.filter((item) => item.title.toLowerCase().includes(needle));
  return {
    items,
    total: items.length,
    offset: 0,
    limit: items.length,
    cursor: null,
  };
}

export async function searchConversations(
  query: string,
  cursor?: string | null,
  options?: ConversationSearchOptions,
): Promise<ConversationSummary[]> {
  return (await searchConversationPage(query, cursor, options)).items;
}

/**
 * Only the conversation currently rendered in the transcript can be read.
 * Off-screen chats would require navigating Gemini, so they return null.
 */
export async function getConversation(id: string): Promise<ConversationDetail | null> {
  if (!id || id !== getConversationId()) return null;

  const messages: ConversationMessage[] = [];
  for (const node of getMessageNodes()) {
    const role = getMessageRole(node);
    if (role !== 'user' && role !== 'assistant') continue;
    const text = getMessageText(node).trim();
    if (!text) continue;
    messages.push({
      id: getMessageId(node) ?? `dom-${messages.length}`,
      role: role as MessageRole,
      text,
      hasCode: node.querySelector('pre, code, code-block') !== null,
      createTime: null,
    });
  }

  return {
    id,
    title: currentConversationTitle(id, collectConversationSummaries()),
    messages,
    createTime: null,
    updateTime: null,
  };
}

/**
 * Gemini's DOM adapter cannot mutate native conversations. Native mutations
 * are gated behind hasNativeConversationActions(); resolve as a no-op so the
 * organizer's local actions still settle.
 */
export async function deleteConversation(id: string): Promise<void> {
  void id;
}

export interface ConversationPatch {
  title?: string;
  isArchived?: boolean;
  isVisible?: boolean;
  isStarred?: boolean;
  gizmoId?: string | null;
}

/**
 * Native conversation mutations are gated; see deleteConversation above.
 */
export async function patchConversation(id: string, patch: ConversationPatch): Promise<void> {
  void id;
  void patch;
}

export async function checkBackend(): Promise<BackendStatus> {
  return { ok: document.querySelector('bard-sidenav') !== null, plan: null };
}
