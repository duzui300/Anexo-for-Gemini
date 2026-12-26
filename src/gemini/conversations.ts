import type { MessageRole } from '@/data/schema';
import {
  applyLocalActivityTimestamps,
  buildConversationSearchIndex,
  searchConversationsWithIndex,
  type ConversationSearchMetadata,
} from '@/domain/conversation-search';
import { useDbStore } from '@/stores/db-store';
import type {
  BackendStatus,
  ConversationDetail,
  ConversationMessage,
  ConversationRouteKind,
  ConversationSummary,
} from '@/types/conversation';
import {
  cachedConversationSummaries,
  mergeCachedSummaries,
  rememberConversations,
  retainConversations,
  splitLiveAndCachedSummaries,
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
  parseConversationRoute,
  USER_MESSAGE_SELECTOR,
  type ConversationRoute,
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

export type ConversationPageStatus = 'ok' | 'timeout' | 'offline' | 'exhausted';

export interface ConversationPage {
  items: ConversationSummary[];
  total: number | null;
  offset: number;
  limit: number;
  cursor: string | null;
  status?: ConversationPageStatus;
  /** Number of leading items on this page from the live phase (remainder are cached-only). */
  liveItemCount?: number;
}

export interface ConversationListOptions {
  limit?: number;
  offset?: number;
  /** Id of the last item already returned; the next page starts after it. */
  cursor?: string | null;
  /**
   * Ordered recent conversation IDs from loaded pages in the active phase.
   * Searched in reverse if `cursor` has vanished so pagination resumes after
   * the nearest surviving anchor instead of jumping to the end.
   */
  fallbackAnchors?: readonly string[];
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
  /** Optional local metadata override; defaults to the active Anexo DB store. */
  metadata?: ConversationSearchMetadata;
}

/**
 * Current Gemini renders history rows as `div.conversation` (or the older
 * `[data-test-id="conversation"]`) with the conversation id in `jslog`; the row
 * is a button, not a link. Older builds rendered `a[href*="/app/"]` rows, so
 * anchors remain a fallback for those and for Gem conversations.
 */
const HISTORY_ROW_SELECTOR =
  '.conversation, [data-test-id="conversation"], [data-testid="conversation"]';
const HISTORY_ANCHOR_SELECTOR = 'a[href*="/app/"], a[href*="/gem/"], a[href*="/share/"]';
const SIDEBAR_EXPAND_SELECTOR = 'button.side-nav-sparkle-button';
const SIDEBAR_CLOSE_JSLOG = '312264';
const HISTORY_REVEAL_TIMEOUT_MS = 5_000;
const HISTORY_REVEAL_POLL_MS = 50;
const HISTORY_SCROLL_TIMEOUT_MS = 2_500;
const HISTORY_SCROLL_SETTLE_MS = 2_500;
const HISTORY_EXHAUSTION_SETTLE_MS = 350;
const HISTORY_EXHAUSTION_CONFIRM_MS = 500;
const SCROLLER_BOTTOM_TOLERANCE_PX = 4;
const SIDEBAR_EXPANDED_MIN_WIDTH = 100;
const SIDEBAR_HEADER_MAX_TOP_PX = 80;
const HISTORY_CONTAINER_SELECTOR = [
  HISTORY_ROW_SELECTOR,
  '.chat-history',
  'infinite-scroller',
  'conversations-list',
  '.conversations-container',
  '.conversation-items-container',
].join(', ');
const CACHE_CURSOR_PREFIX = 'cache:';
const NATIVE_LOADING_SELECTOR = [
  '[aria-busy="true"]',
  '[role="progressbar"]',
  'mat-spinner',
  'mat-progress-spinner',
  'mat-progress-bar',
  '.loading-indicator',
  '.spinner',
].join(', ');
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

interface ScrapedConversationIdentity {
  id: string;
  routeKind?: ConversationRouteKind;
  gemId?: string | null;
}

function summaryFor(
  id: string,
  title: string,
  route?: Pick<ScrapedConversationIdentity, 'routeKind' | 'gemId'>,
): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: route?.gemId ?? null,
    ...(route?.routeKind ? { routeKind: route.routeKind } : {}),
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

function conversationRouteFromHref(element: Element | null): ConversationRoute | null {
  const href = element?.getAttribute('href');
  if (!href) return null;
  try {
    return parseConversationRoute(new URL(href, location.href).href);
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

function rowConversationRoute(row: Element): ScrapedConversationIdentity | null {
  // The id can sit on the row, on a nested wrapper, or in a link. Gemini's
  // frontends differ, so check the row and its first id-bearing descendant.
  const anchor = row.matches('a[href]')
    ? row
    : (row.querySelector(HISTORY_ANCHOR_SELECTOR) ?? row.querySelector('a[href]'));
  const anchorRoute = conversationRouteFromHref(anchor);

  const sources: Element[] = [row];
  const nested = row.querySelector(
    '[data-conversation-id], [jslog*="c_"], a[href*="/app/"], a[href*="/gem/"], a[href*="/share/"]',
  );
  if (nested) sources.push(nested);

  for (const source of sources) {
    // Collapsed rows keep the id in data-conversation-id even when jslog is empty.
    const dataId = source.getAttribute('data-conversation-id')?.replace(/^c_/, '');
    if (dataId) {
      return anchorRoute?.id === dataId ? anchorRoute : { id: dataId };
    }
    const fromJslog = conversationIdFromJslog(source);
    if (fromJslog) {
      return anchorRoute?.id === fromJslog ? anchorRoute : { id: fromJslog };
    }
    const sourceAnchor = source.matches('a[href]') ? source : source.querySelector('a[href]');
    const fromHref = conversationRouteFromHref(sourceAnchor);
    if (fromHref) return fromHref;
  }
  return anchorRoute;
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
  identity: ScrapedConversationIdentity | null,
  title: string,
): void {
  if (!identity?.id || seen.has(identity.id)) return;
  seen.add(identity.id);
  items.push(summaryFor(identity.id, title, identity));
}

/** Unique rendered history rows in DOM order. `/app` and `/app/` are new chats. */
function scrapeSidebarItems(): ConversationSummary[] {
  const items: ConversationSummary[] = [];
  const seen = new Set<string>();

  for (const scope of sidebarScopes()) {
    for (const row of scope.querySelectorAll<HTMLElement>(HISTORY_ROW_SELECTOR)) {
      addSummary(items, seen, rowConversationRoute(row), rowTitle(row));
    }
    // Gemini's row wrapper changes between frontends; the id attribute does not.
    for (const logged of scope.querySelectorAll<HTMLElement>(
      '[jslog*="c_"], [data-conversation-id]',
    )) {
      if (logged.closest(HISTORY_ROW_SELECTOR)) continue;
      addSummary(items, seen, rowConversationRoute(logged), rowTitle(logged));
    }
    for (const anchor of scope.querySelectorAll<HTMLAnchorElement>(HISTORY_ANCHOR_SELECTOR)) {
      // Rows already read above; this covers older UIs without a row wrapper.
      if (anchor.closest(HISTORY_ROW_SELECTOR)) continue;
      addSummary(items, seen, conversationRouteFromHref(anchor), titleFromElement(anchor));
    }
  }

  setParsedHistoryRows(items.length);
  return items;
}

function isVisibleElement(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isSidebarElementExpanded(sidebar: HTMLElement): boolean {
  return (
    !sidebar.classList.contains('collapsed') &&
    sidebar.getBoundingClientRect().width >= SIDEBAR_EXPANDED_MIN_WIDTH
  );
}

function expandedSidebars(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav')).filter(
    isSidebarElementExpanded,
  );
}

/**
 * Gemini keeps its history rows out of the DOM while the native sidebar loads
 * collapsed (the 52px rail). The collapse state lives in Gemini's own storage,
 * so this only reports whether all rendered sidebars are collapsed right now.
 */
function collapsedSidebar(): HTMLElement | null {
  const sidebars = Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav'));
  if (sidebars.length === 0 || sidebars.some(isSidebarElementExpanded)) return null;
  return sidebars[0] ?? null;
}

const SCROLLABLE_OVERFLOW_Y = new Set(['auto', 'scroll', 'overlay']);

function isRtlDirection(element?: Element | null): boolean {
  const dirAttr = (
    element?.closest('[dir]')?.getAttribute('dir') ||
    document.dir ||
    document.documentElement.getAttribute('dir') ||
    document.body?.getAttribute('dir') ||
    ''
  )
    .trim()
    .toLowerCase();
  if (dirAttr === 'rtl') return true;
  if (dirAttr === 'ltr') return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const candidates = [element, document.body, document.documentElement];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const computed = window.getComputedStyle(candidate).direction?.toLowerCase();
      if (computed === 'rtl') return true;
      if (computed === 'ltr') return false;
    }
  }
  return false;
}

function rectTop(rect: DOMRect): number {
  if (Number.isFinite(rect.top)) return rect.top;
  if (Number.isFinite(rect.y)) return rect.y;
  return 0;
}

function isHeaderToggleCandidate(toggle: HTMLElement, state: string): boolean {
  if (toggle.getAttribute('aria-expanded') !== state || !isVisibleElement(toggle)) return false;
  const hasPopup = toggle.getAttribute('aria-haspopup');
  if (hasPopup !== null && hasPopup.trim().toLowerCase() !== 'false') return false;
  if (toggle.closest(HISTORY_CONTAINER_SELECTOR) !== null) return false;
  return true;
}

/**
 * Gemini's header toggle carries `aria-expanded` in every locale we have seen.
 * Prefer sidenav-scoped header toggles first, then fall back to a direction-aware
 * leading-edge header check so menus and other expanders are ignored in both
 * LTR and RTL layouts.
 */
function headerToggle(expanded: boolean): HTMLElement | null {
  const state = String(expanded);
  for (const sidebar of document.querySelectorAll<HTMLElement>('bard-sidenav')) {
    const sidebarTop = rectTop(sidebar.getBoundingClientRect());
    for (const toggle of sidebar.querySelectorAll<HTMLElement>('button[aria-expanded]')) {
      if (!isHeaderToggleCandidate(toggle, state)) continue;
      const top = rectTop(toggle.getBoundingClientRect());
      if (top - sidebarTop < SIDEBAR_HEADER_MAX_TOP_PX) {
        return toggle;
      }
    }
  }
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
  const toggles = Array.from(document.querySelectorAll<HTMLElement>('button[aria-expanded]'));
  for (const toggle of toggles) {
    if (!isHeaderToggleCandidate(toggle, state)) continue;
    const rect = toggle.getBoundingClientRect();
    const left = Number.isFinite(rect.left) ? rect.left : rect.x;
    const top = rectTop(rect);
    const right = Number.isFinite(rect.right) ? rect.right : left + rect.width;
    if (top >= SIDEBAR_HEADER_MAX_TOP_PX) continue;
    if (isRtlDirection(toggle)) {
      if (viewportWidth - right < 320) return toggle;
    } else if (left < 320) {
      return toggle;
    }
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

interface ActiveReveal {
  account: string;
  epoch: number;
  controller: AbortController;
  waiters: number;
  promise: Promise<boolean>;
}

let railRestoreTimer: number | null = null;
let railExpandedByAnexo = false;
let railExpansionGeneration = 0;
let revealInFlight: ActiveReveal | null = null;

function abortActiveReveal(): void {
  if (!revealInFlight) return;
  const active = revealInFlight;
  revealInFlight = null;
  active.controller.abort();
}

function expandRailForHistory(): number | null {
  if (!collapsedSidebar()) return null;
  const expand = sidebarExpandButton();
  if (!expand) return null;
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  expand.click();
  railExpandedByAnexo = true;
  railExpansionGeneration += 1;
  return railExpansionGeneration;
}

function restoreRailNow(generation?: number): void {
  if (generation !== undefined && generation !== railExpansionGeneration) return;
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  if (!railExpandedByAnexo) return;
  const hasSidebar = document.querySelector('bard-sidenav') !== null;
  if (!hasSidebar || !isSidebarExpanded()) {
    railExpandedByAnexo = false;
    return;
  }
  const collapse = sidebarCollapseButton();
  if (!collapse) return;
  railExpandedByAnexo = false;
  collapse.click();
}

function restoreRailSoon(delayMs: number, generation?: number): void {
  if (!railExpandedByAnexo) return;
  if (generation !== undefined && generation !== railExpansionGeneration) return;
  const expectedGeneration = generation ?? railExpansionGeneration;
  if (railRestoreTimer !== null) window.clearTimeout(railRestoreTimer);
  railRestoreTimer = window.setTimeout(() => {
    railRestoreTimer = null;
    restoreRailNow(expectedGeneration);
  }, delayMs);
}

async function runRevealSidebarHistory(guard?: ReadGuard): Promise<boolean> {
  if (guard && !isReadValid(guard)) return false;
  const sidebars = Array.from(document.querySelectorAll<HTMLElement>('bard-sidenav'));
  if (sidebars.length === 0) return false;
  if (!collapsedSidebar()) return true;
  const generation = expandRailForHistory();
  if (generation === null) return false;
  const found = await waitForHistoryRows(guard);
  if (guard && !isReadValid(guard)) {
    restoreRailNow(generation);
    return false;
  }
  const expanded = isSidebarExpanded();
  // The click did not expand anything; do not touch whatever else it opened.
  if (!found && !expanded) {
    if (railExpansionGeneration === generation) {
      railExpandedByAnexo = false;
    }
    return true;
  }
  if (found) {
    // Let the expansion finish so the close control is mounted.
    await waitWithGuard(120, guard);
  }
  restoreRailNow(generation);
  return !guard || isReadValid(guard);
}

/**
 * Gemini drops every history row while the native sidebar is collapsed, so the
 * organizer would show nothing on a fresh load. Expand the sidebar just long
 * enough to read the rows, then put it back the way the user had it. Rows stay
 * mounted after the collapse, so one successful attempt per page load is enough.
 * Concurrent callers share a single in-flight reveal backed by an internal
 * AbortController so one caller aborting does not disrupt remaining waiters;
 * returns false only when the shell is not ready, letting a later query retry.
 */
async function revealSidebarHistory(guard?: ReadGuard): Promise<boolean> {
  if (guard && !isReadValid(guard)) return false;
  const account = guard?.account ?? currentAccountKey();
  const epoch = guard?.epoch ?? syncAccountEpoch(account);

  let active = revealInFlight;
  if (active && (active.account !== account || active.epoch !== epoch)) {
    abortActiveReveal();
    active = null;
  }
  if (!active) {
    const controller = new AbortController();
    const sharedGuard: ReadGuard = { account, epoch, signal: controller.signal };
    const created: ActiveReveal = {
      account,
      epoch,
      controller,
      waiters: 0,
      promise: Promise.resolve(false),
    };
    created.promise = runRevealSidebarHistory(sharedGuard).finally(() => {
      if (revealInFlight === created) {
        revealInFlight = null;
      }
    });
    revealInFlight = created;
    active = created;
  }

  active.waiters += 1;
  const currentActive = active;

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const signal = guard?.signal;

    const releaseWaiter = (aborted: boolean) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      currentActive.waiters = Math.max(0, currentActive.waiters - 1);
      if (aborted && currentActive.waiters === 0) {
        if (revealInFlight === currentActive) {
          revealInFlight = null;
        }
        currentActive.controller.abort();
      }
    };

    const onAbort = () => {
      releaseWaiter(true);
      resolve(false);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    void currentActive.promise.then(
      (result) => {
        if (settled) return;
        releaseWaiter(false);
        resolve(result && (!guard || isReadValid(guard)));
      },
      () => {
        if (settled) return;
        releaseWaiter(false);
        resolve(false);
      },
    );
  });
}

function hasScrollableOverflowY(element: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  const overflowY = window.getComputedStyle(element).overflowY?.toLowerCase();
  return SCROLLABLE_OVERFLOW_Y.has(overflowY);
}

/** The native history list Gemini scrolls to render older rows. */
function nativeHistoryScroller(): HTMLElement | null {
  const sidebars = expandedSidebars();
  if (sidebars.length === 0) return null;
  for (const sidebar of sidebars) {
    for (const direct of sidebar.querySelectorAll<HTMLElement>('infinite-scroller')) {
      if (direct.scrollHeight > direct.clientHeight + 20) return direct;
    }
  }
  for (const sidebar of sidebars) {
    for (const element of sidebar.querySelectorAll<HTMLElement>('*')) {
      if (
        element.clientHeight > 80 &&
        element.scrollHeight > element.clientHeight + 20 &&
        hasScrollableOverflowY(element)
      ) {
        return element;
      }
    }
  }
  return null;
}

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function isSidebarExpanded(): boolean {
  return expandedSidebars().length > 0;
}

function isScrollerAtBottom(scroller: HTMLElement): boolean {
  return (
    scroller.scrollTop + scroller.clientHeight >=
    scroller.scrollHeight - SCROLLER_BOTTOM_TOLERANCE_PX
  );
}

function hasActiveNativeLoadingIndicator(scroller?: HTMLElement): boolean {
  const owningSidebar = scroller?.closest<HTMLElement>('bard-sidenav') ?? null;
  const scopes = owningSidebar
    ? [owningSidebar, ...expandedSidebars().filter((sidebar) => sidebar !== owningSidebar)]
    : expandedSidebars();
  for (const sidebar of scopes) {
    for (const indicator of sidebar.querySelectorAll<HTMLElement>(NATIVE_LOADING_SELECTOR)) {
      if (indicator.getAttribute('aria-hidden') === 'true') continue;
      const style = window.getComputedStyle(indicator);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      return true;
    }
  }
  return false;
}

function waitWithGuard(delayMs: number, guard?: ReadGuard): Promise<boolean> {
  return new Promise((resolve) => {
    if (guard && !isReadValid(guard)) {
      resolve(false);
      return;
    }
    let done = false;
    let timer: number | null = null;
    const finish = (valid: boolean) => {
      if (done) return;
      done = true;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      guard?.signal?.removeEventListener('abort', onAbort);
      resolve(valid);
    };
    const onAbort = () => finish(false);
    guard?.signal?.addEventListener('abort', onAbort, { once: true });
    timer = window.setTimeout(() => {
      finish(!guard || isReadValid(guard));
    }, delayMs);
  });
}

function waitForMoreHistoryRows(
  previous: number,
  guard?: ReadGuard,
  timeoutMs: number = HISTORY_SCROLL_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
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

type OlderHistoryResult = 'grew' | 'exhausted' | 'timeout' | 'offline' | 'unavailable';

function canConfirmScrollerExhaustion(scroller: HTMLElement): boolean {
  const owningSidebar = scroller.closest<HTMLElement>('bard-sidenav');
  return (
    isBrowserOnline() &&
    (owningSidebar ? isSidebarElementExpanded(owningSidebar) : isSidebarExpanded()) &&
    isScrollerAtBottom(scroller) &&
    !hasActiveNativeLoadingIndicator(scroller) &&
    scrapeSidebarItems().length > 0
  );
}

/**
 * Gemini renders its history in batches of about twenty rows and appends the
 * next batch when its own list reaches the bottom. Scroll that list so the next
 * Anexo page can read the older conversations. One batch per call lets the
 * organizer's sentinel page naturally instead of blocking on the whole history.
 */
async function loadOlderHistory(guard?: ReadGuard): Promise<OlderHistoryResult> {
  const initialGeneration = railExpandedByAnexo ? railExpansionGeneration : undefined;
  if (guard && !isReadValid(guard)) {
    if (initialGeneration !== undefined) restoreRailNow(initialGeneration);
    return 'unavailable';
  }
  if (!isBrowserOnline()) {
    if (initialGeneration !== undefined) restoreRailNow(initialGeneration);
    return 'offline';
  }
  // A batch is in flight; postpone any pending restore of the native rail.
  if (railRestoreTimer !== null) {
    window.clearTimeout(railRestoreTimer);
    railRestoreTimer = null;
  }
  let expansionGeneration = initialGeneration;
  let scroller = nativeHistoryScroller();
  if (!scroller) {
    const expandedGeneration = expandRailForHistory();
    if (expandedGeneration === null) {
      return isSidebarExpanded() && scrapeSidebarItems().length > 0 ? 'exhausted' : 'unavailable';
    }
    expansionGeneration = expandedGeneration;
    if (!(await waitWithGuard(250, guard))) {
      restoreRailNow(expansionGeneration);
      return 'unavailable';
    }
    if (!isBrowserOnline()) {
      restoreRailNow(expansionGeneration);
      return 'offline';
    }
    scroller = nativeHistoryScroller();
    if (!scroller) {
      const expanded = isSidebarExpanded() && scrapeSidebarItems().length > 0;
      // Nothing scrollable here; do not leave the rail expanded.
      restoreRailNow(expansionGeneration);
      return expanded ? 'exhausted' : 'unavailable';
    }
  }
  const previous = scrapeSidebarItems().length;
  nativeHistoryGrowingDepth += 1;
  let result: OlderHistoryResult;
  try {
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    const grew = await waitForMoreHistoryRows(previous, guard, HISTORY_SCROLL_TIMEOUT_MS);
    if (guard && !isReadValid(guard)) {
      result = 'unavailable';
    } else if (grew) {
      nativeHistoryGrowthUntil = Date.now() + 2_000;
      result = 'grew';
    } else if (!isBrowserOnline()) {
      result = 'offline';
    } else if (canConfirmScrollerExhaustion(scroller)) {
      // Confirmed double-check: wait a short settle delay, scroll to the bottom
      // a second time, and confirm zero new rows with no active loading indicator.
      const stillValid = await waitWithGuard(HISTORY_EXHAUSTION_SETTLE_MS, guard);
      if (!stillValid) {
        result = 'unavailable';
      } else if (!isBrowserOnline()) {
        result = 'offline';
      } else if (scrapeSidebarItems().length > previous) {
        nativeHistoryGrowthUntil = Date.now() + 2_000;
        result = 'grew';
      } else if (canConfirmScrollerExhaustion(scroller)) {
        scroller.scrollTop = scroller.scrollHeight;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        const grewOnConfirm = await waitForMoreHistoryRows(
          previous,
          guard,
          HISTORY_EXHAUSTION_CONFIRM_MS,
        );
        if (guard && !isReadValid(guard)) {
          result = 'unavailable';
        } else if (grewOnConfirm) {
          nativeHistoryGrowthUntil = Date.now() + 2_000;
          result = 'grew';
        } else if (!isBrowserOnline()) {
          result = 'offline';
        } else if (canConfirmScrollerExhaustion(scroller)) {
          result = 'exhausted';
        } else {
          result = 'timeout';
        }
      } else {
        result = 'timeout';
      }
    } else {
      result = 'timeout';
    }
  } finally {
    nativeHistoryGrowingDepth = Math.max(0, nativeHistoryGrowingDepth - 1);
  }
  if (result === 'unavailable' || (guard && !isReadValid(guard))) {
    if (expansionGeneration !== undefined) restoreRailNow(expansionGeneration);
    return 'unavailable';
  }
  if (result === 'offline') {
    if (expansionGeneration !== undefined) restoreRailNow(expansionGeneration);
    return 'offline';
  }
  // Keep the rail open while the user pages through history, then restore the
  // collapsed state after a quiet moment.
  if (railExpandedByAnexo && expansionGeneration !== undefined) {
    restoreRailSoon(HISTORY_SCROLL_SETTLE_MS, expansionGeneration);
  }
  return result;
}

export const POST_SWITCH_DEFERRAL_TTL_MS = 5_000;

let accountEpoch = 0;
let trackedAccount: string | null = null;
let deferredBaseline: {
  account: string;
  ids: ReadonlySet<string>;
  expiresAt: number;
} | null = null;
let baselineInstalledForEpoch = false;
let lastObservedSidebar: { account: string; ids: readonly string[] } | null = null;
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

function recordObservedSidebar(
  account: string,
  ids: readonly string[],
  collapsed: boolean,
  hasSidebar: boolean,
): void {
  if (deferredBaseline !== null && Date.now() >= deferredBaseline.expiresAt) {
    deferredBaseline = null;
  }
  if (
    !hasSidebar ||
    collapsed ||
    ids.length === 0 ||
    deferredBaseline !== null ||
    (trackedAccount !== null && account !== trackedAccount)
  ) {
    return;
  }
  lastObservedSidebar = { account, ids: [...ids] };
}

function recordObservedSidebarFromDom(account: string): void {
  const hasSidebar = document.querySelector('bard-sidenav') !== null;
  if (!hasSidebar || !isSidebarExpanded()) return;
  const ids = scrapeSidebarItems().map((item) => item.id);
  recordObservedSidebar(account, ids, false, hasSidebar);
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
    baselineInstalledForEpoch = false;
    if (lastObservedSidebar && lastObservedSidebar.account !== account) {
      lastObservedSidebar = null;
    }
  } else if (trackedAccount !== account) {
    const previousAccount = trackedAccount;
    const fallbackIds =
      previousBaselineIds === undefined && lastObservedSidebar?.account === previousAccount
        ? lastObservedSidebar.ids
        : undefined;
    const baselineIds = previousBaselineIds ?? fallbackIds;
    trackedAccount = account;
    accountEpoch += 1;
    abortActiveReveal();
    lastObservedSidebar = null;
    if (baselineIds && baselineIds.length > 0) {
      deferredBaseline = {
        account,
        ids: new Set(baselineIds),
        expiresAt: Date.now() + POST_SWITCH_DEFERRAL_TTL_MS,
      };
      baselineInstalledForEpoch = true;
    } else {
      deferredBaseline = null;
      baselineInstalledForEpoch = false;
    }
  } else if (previousBaselineIds && previousBaselineIds.length > 0 && !baselineInstalledForEpoch) {
    deferredBaseline = {
      account,
      ids: new Set(previousBaselineIds),
      expiresAt: Date.now() + POST_SWITCH_DEFERRAL_TTL_MS,
    };
    baselineInstalledForEpoch = true;
    lastObservedSidebar = null;
    accountEpoch += 1;
    abortActiveReveal();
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
  if (deferredBaseline.account !== account || Date.now() >= deferredBaseline.expiresAt) {
    deferredBaseline = null;
    return false;
  }
  const sidebarIds = scrapeSidebarItems().map((item) => item.id);
  if (sameIdSet(deferredBaseline.ids, sidebarIds)) return true;
  deferredBaseline = null;
  return false;
}

function emptyPage(
  offset: number,
  limit: number,
  status: ConversationPageStatus = 'ok',
): ConversationPage {
  return { items: [], total: 0, offset, limit, cursor: null, status };
}

interface ParsedPageCursor {
  phase: 'live' | 'cache';
  afterId: string | null;
}

function parsePageCursor(cursor: string | null | undefined): ParsedPageCursor {
  if (!cursor) return { phase: 'live', afterId: null };
  if (cursor.startsWith(CACHE_CURSOR_PREFIX)) {
    const id = cursor.slice(CACHE_CURSOR_PREFIX.length);
    return { phase: 'cache', afterId: id.length > 0 ? id : null };
  }
  return { phase: 'live', afterId: cursor };
}

function encodeCacheCursor(id: string | null): string {
  return id ? `${CACHE_CURSOR_PREFIX}${id}` : CACHE_CURSOR_PREFIX;
}

function resolveStartIndexAfterCursor(
  items: readonly ConversationSummary[],
  afterId: string | null,
  fallbackAnchors?: readonly string[],
): number {
  if (!afterId) return 0;
  const directIndex = items.findIndex((item) => item.id === afterId);
  if (directIndex >= 0) return directIndex + 1;
  if (fallbackAnchors && fallbackAnchors.length > 0) {
    const indexById = new Map<string, number>();
    for (let i = 0; i < items.length; i += 1) {
      const id = items[i]!.id;
      if (!indexById.has(id)) indexById.set(id, i);
    }
    for (let i = fallbackAnchors.length - 1; i >= 0; i -= 1) {
      const anchorIndex = indexById.get(fallbackAnchors[i]!);
      if (anchorIndex !== undefined) return anchorIndex + 1;
    }
  }
  return 0;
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
  const ids = items.map((item) => item.id);
  const collapsed = hasSidebar ? !isSidebarExpanded() : false;
  recordObservedSidebar(currentAccountKey(), ids, collapsed, hasSidebar);
  return {
    ids,
    signature: items.map((item) => `${item.id}:${item.title}`).join('|'),
    collapsed,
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
  abortActiveReveal();
  if (railExpandedByAnexo) {
    restoreRailSoon(0, railExpansionGeneration);
  }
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
  const currentRoute = parseConversationRoute();
  if (currentRoute) {
    const existingIndex = items.findIndex((item) => item.id === currentRoute.id);
    if (existingIndex >= 0) {
      const existing = items[existingIndex]!;
      if (!existing.routeKind || (currentRoute.gemId && !existing.gizmoId)) {
        items[existingIndex] = {
          ...existing,
          routeKind: currentRoute.routeKind,
          gizmoId: currentRoute.gemId ?? existing.gizmoId,
        };
      }
    } else if (document.querySelector(MESSAGE_SELECTOR) !== null) {
      items.unshift(
        summaryFor(currentRoute.id, currentConversationTitle(currentRoute.id, items), currentRoute),
      );
    }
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

  const parsedCursor = parsePageCursor(options.cursor);
  const hasSidebar = document.querySelector('bard-sidenav') !== null;
  const liveRaw = await collectLiveSummaries(guard);
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);

  let live = withAccount(liveRaw, account);
  let olderResult: OlderHistoryResult | null = null;
  if (parsedCursor.phase === 'live' && (startOffset > 0 || options.cursor) && hasSidebar) {
    // A page beyond the current snapshot asks Gemini's own list for older rows.
    olderResult = await loadOlderHistory(guard);
    if (!isReadValid(guard)) return emptyPage(startOffset, limit);
    if (olderResult === 'grew' || olderResult === 'exhausted') {
      live = withAccount(collectConversationSummaries(), account);
    }
  }
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);

  const historyExhausted = olderResult === 'exhausted';
  const deferred = isDeferredPostSwitchScrape(account);
  if (!deferred) {
    await rememberConversations(live, account);
    if (!isReadValid(guard)) return emptyPage(startOffset, limit);
    recordObservedSidebarFromDom(account);
    if (historyExhausted && live.length > 0) {
      const liveIds = new Set(live.map((item) => item.id));
      const staleIds = await retainConversations(liveIds, account);
      if (!isReadValid(guard)) return emptyPage(startOffset, limit);
      onCompleteHistoryReconciled?.(account, staleIds);
    }
  }

  const cached = await cachedConversationSummaries(account);
  if (!isReadValid(guard)) return emptyPage(startOffset, limit);
  const { live: rawHydratedLive, cachedOnly: rawCachedOnly } = splitLiveAndCachedSummaries(
    deferred ? [] : live,
    cached,
  );
  const localDb = useDbStore.getState().db;
  const hydratedLive = applyLocalActivityTimestamps(rawHydratedLive, localDb);
  const cachedOnly = applyLocalActivityTimestamps(rawCachedOnly, localDb);
  const total = hydratedLive.length + cachedOnly.length;

  // Phase 2: cached-only tail (only entered after live rows are exhausted or unavailable).
  if (parsedCursor.phase === 'cache') {
    const cacheStart = resolveStartIndexAfterCursor(
      cachedOnly,
      parsedCursor.afterId,
      options.fallbackAnchors,
    );
    const items = cachedOnly.slice(cacheStart, cacheStart + limit);
    const hasMoreCache = cacheStart + items.length < cachedOnly.length;
    const cursor =
      hasMoreCache && items.length > 0 ? encodeCacheCursor(items[items.length - 1]!.id) : null;
    return {
      items,
      total,
      offset: hydratedLive.length + cacheStart,
      limit,
      cursor,
      status: cursor ? 'ok' : 'exhausted',
      liveItemCount: 0,
    };
  }

  // Phase 1: live sidebar rows first so PAGE_SIZE never lands a cursor inside
  // cached-only rows ahead of future live batches.
  let start = startOffset;
  if (parsedCursor.afterId) {
    start = resolveStartIndexAfterCursor(
      hydratedLive,
      parsedCursor.afterId,
      options.fallbackAnchors,
    );
  }

  // Transient timeout or offline failure: preserve the live cursor so the user
  // can retry from the exact same position without skipping rows or ending scroll.
  if (olderResult === 'timeout' || olderResult === 'offline') {
    const unreadLive = hydratedLive.slice(start, start + limit);
    const preservedCursor =
      unreadLive.length > 0
        ? (unreadLive[unreadLive.length - 1]?.id ?? options.cursor ?? null)
        : (options.cursor ?? hydratedLive[hydratedLive.length - 1]?.id ?? null);
    return {
      items: unreadLive,
      total,
      offset: start,
      limit,
      cursor: preservedCursor,
      status: olderResult,
      liveItemCount: unreadLive.length,
    };
  }

  // If no live rows are rendered on the first page (e.g. collapsed sidebar or offline
  // cold load), serve the active account's cached rows as fallback.
  if (hydratedLive.length === 0 && start === 0) {
    const items = cachedOnly.slice(0, limit);
    const hasMoreCache = items.length < cachedOnly.length;
    const cursor =
      hasMoreCache && items.length > 0 ? encodeCacheCursor(items[items.length - 1]!.id) : null;
    return {
      items,
      total,
      offset: 0,
      limit,
      cursor,
      status: cursor ? 'ok' : hasSidebar ? 'ok' : 'exhausted',
      liveItemCount: 0,
    };
  }

  const liveItems = hydratedLive.slice(start, start + limit);
  const hasMoreLiveInMemory = start + liveItems.length < hydratedLive.length;

  // Still paging through live rows (more live rows in memory, just grew, or first page with sidebar).
  if (
    hasMoreLiveInMemory ||
    olderResult === 'grew' ||
    (start === 0 && hasSidebar && liveItems.length > 0)
  ) {
    const cursor =
      liveItems.length > 0
        ? (liveItems[liveItems.length - 1]?.id ?? null)
        : olderResult === 'grew'
          ? (hydratedLive[hydratedLive.length - 1]?.id ?? null)
          : null;
    return {
      items: liveItems,
      total,
      offset: start,
      limit,
      cursor,
      status: 'ok',
      liveItemCount: liveItems.length,
    };
  }

  // Live rows are either confirmed exhausted or the native sidebar cannot scroll further.
  // Emit any remaining active-account cached-only rows only now that live rows are done.
  if (cachedOnly.length > 0) {
    const remainingCapacity = Math.max(0, limit - liveItems.length);
    const tailItems = remainingCapacity > 0 ? cachedOnly.slice(0, remainingCapacity) : [];
    const items = [...liveItems, ...tailItems];
    const hasMoreCache = tailItems.length < cachedOnly.length;
    const cursor = hasMoreCache
      ? encodeCacheCursor(tailItems.length > 0 ? tailItems[tailItems.length - 1]!.id : null)
      : null;
    return {
      items,
      total,
      offset: start,
      limit,
      cursor,
      status: cursor ? 'ok' : historyExhausted ? 'exhausted' : 'ok',
      liveItemCount: liveItems.length,
    };
  }

  return {
    items: liveItems,
    total,
    offset: start,
    limit,
    cursor: null,
    status: historyExhausted || !hasSidebar ? 'exhausted' : 'ok',
    liveItemCount: liveItems.length,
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
    recordObservedSidebarFromDom(account);
  }
  const cached = await cachedConversationSummaries(account);
  if (!isReadValid(guard)) return emptyPage(0, 0);
  const metadata = options.metadata ?? useDbStore.getState().db;
  const searchIndex = buildConversationSearchIndex(metadata);
  const all = applyLocalActivityTimestamps(
    mergeCachedSummaries(deferred ? [] : live, cached),
    searchIndex,
  );
  const items = needle
    ? searchConversationsWithIndex(all, needle, searchIndex).map((hit) => hit.conversation)
    : all;
  return {
    items,
    total: items.length,
    offset: 0,
    limit: items.length,
    cursor: null,
    status: 'ok',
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
