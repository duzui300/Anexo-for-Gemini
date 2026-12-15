export type LocationChangeHandler = (next: URL, previous: URL) => void;

/** Preserve the active `/u/<n>` or `/b/<n>` account prefix when building Gemini URLs. */
export function accountPrefix(pathname: string = location.pathname): string {
  const match = pathname.match(/^(\/[ub]\/\d+)(?:\/|$)/);
  return match?.[1] ?? '';
}

export function buildConversationUrl(
  id?: string | null,
  pathname: string = location.pathname,
): string {
  const prefix = accountPrefix(pathname);
  if (!id) return `${prefix}/app`;
  return `${prefix}/app/${encodeURIComponent(id)}`;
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
