import type { ConversationRouteKind } from '@/types/conversation';

export type LocationChangeHandler = (next: URL, previous: URL) => void;

export interface ConversationUrlRoute {
  routeKind?: ConversationRouteKind;
  gemId?: string | null;
}

const ACCOUNT_PATH_RE = /^\/([ub]\/\d+)(?:\/|$)/;

/** Account key for the active Gemini path: `u/<n>` (defaulting bare paths to `u/0`) or `b/<n>`. */
export function accountKeyFromPath(pathname: string = location.pathname): string {
  const match = pathname.match(ACCOUNT_PATH_RE);
  return match?.[1] ?? 'u/0';
}

/** URL prefix for a known account key; unknown or legacy default accounts stay at the root. */
export function accountPrefixFor(account?: string | null): string {
  return account && /^[ub]\/\d+$/.test(account) ? `/${account}` : '';
}

/** Account key of the page that is open right now. */
export function currentAccountKey(): string {
  return accountKeyFromPath(location.pathname);
}

/** Preserve the active `/u/<n>` or `/b/<n>` account prefix when building Gemini URLs. */
export function accountPrefix(pathname: string = location.pathname): string {
  const match = pathname.match(ACCOUNT_PATH_RE);
  return match ? `/${match[1]}` : '';
}

function conversationPath(id: string, route?: ConversationUrlRoute | null): string {
  const encodedId = encodeURIComponent(id);
  if (route?.routeKind === 'gem' && route.gemId) {
    return `/gem/${encodeURIComponent(route.gemId)}/${encodedId}`;
  }
  if (route?.routeKind === 'share') {
    return `/share/${encodedId}`;
  }
  return `/app/${encodedId}`;
}

export function buildConversationUrl(
  id?: string | null,
  pathname: string = location.pathname,
  route?: ConversationUrlRoute | null,
): string {
  const prefix = accountPrefix(pathname);
  if (!id) return `${prefix}/app`;
  return `${prefix}${conversationPath(id, route)}`;
}

/**
 * Link to a conversation in the account that owns it. Summaries belonging to the
 * open account (or legacy summaries without an account) keep the open page's
 * prefix so bare primary-account routes (`/app`, `/gem/...`, `/share/...`) do
 * not get rewritten to `/u/0/...`, while cross-account links use the owning
 * account's explicit prefix.
 */
export function buildConversationUrlForAccount(
  id?: string | null,
  account?: string | null,
  route?: ConversationUrlRoute | null,
): string {
  const prefix =
    account === undefined || account === null || account === currentAccountKey()
      ? accountPrefix(location.pathname)
      : accountPrefixFor(account);
  if (!id) return `${prefix}/app`;
  return `${prefix}${conversationPath(id, route)}`;
}

const listeners = new Set<LocationChangeHandler>();
let currentUrl: URL | null = null;
let pollTimer: number | null = null;
let attached = false;

function checkLocation() {
  let next: URL;
  try {
    next = new URL(location.href);
  } catch {
    return;
  }
  if (!currentUrl) {
    currentUrl = next;
    return;
  }
  if (next.href === currentUrl.href) return;
  const previous = currentUrl;
  currentUrl = next;
  for (const listener of Array.from(listeners)) {
    listener(next, previous);
  }
}

function syncPolling() {
  if (listeners.size === 0 || (typeof document !== 'undefined' && document.hidden)) {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    return;
  }
  if (pollTimer === null) {
    pollTimer = window.setInterval(checkLocation, 300);
  }
}

function onVisibilityChange() {
  if (typeof document !== 'undefined' && !document.hidden) checkLocation();
  syncPolling();
}

function attachGlobalListeners() {
  if (attached) return;
  attached = true;
  currentUrl = new URL(location.href);
  window.addEventListener('popstate', checkLocation);
  window.addEventListener('wxt:locationchange', checkLocation);
  document.addEventListener('visibilitychange', onVisibilityChange);
  syncPolling();
}

function detachGlobalListeners() {
  if (!attached) return;
  attached = false;
  window.removeEventListener('popstate', checkLocation);
  window.removeEventListener('wxt:locationchange', checkLocation);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  currentUrl = null;
}

/**
 * Gemini is a SPA. popstate covers back/forward; a single shared visibility-aware
 * poll covers pushState navigations from an isolated world.
 */
export function onLocationChange(handler: LocationChangeHandler): () => void {
  listeners.add(handler);
  attachGlobalListeners();

  return () => {
    listeners.delete(handler);
    if (listeners.size === 0) detachGlobalListeners();
  };
}
