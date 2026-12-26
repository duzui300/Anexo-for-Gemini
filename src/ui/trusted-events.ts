export interface TrustableEvent {
  isTrusted?: boolean;
  nativeEvent?: { isTrusted?: boolean };
}

/**
 * Returns true only for browser-dispatched user events (`event.isTrusted === true`).
 * Supports both native DOM events and React synthetic events.
 */
export function isTrustedUserEvent(event: TrustableEvent | null | undefined): boolean {
  if (!event) return false;
  if (event.nativeEvent) {
    return event.nativeEvent.isTrusted === true;
  }
  return event.isTrusted === true;
}
