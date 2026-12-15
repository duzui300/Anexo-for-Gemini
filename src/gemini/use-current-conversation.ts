import { useEffect, useState } from 'react';
import { accountKeyFromPath, onLocationChange } from './navigation';
import { getConversationId } from './selectors';

/** Tracks the Gemini conversation ID across the SPA's pushState navigations. */
export function useCurrentConversationId(): string | null {
  const [id, setId] = useState<string | null>(() => getConversationId());

  useEffect(() => {
    // Sync once after mount: an SPA navigation can land between the state
    // initializer and the listener registration.
    setId(getConversationId());
    return onLocationChange(() => setId(getConversationId()));
  }, []);

  return id;
}

/** Tracks the signed-in Gemini account (`default`, `u/<n>`, or `b/<n>`). */
export function useCurrentAccountKey(): string {
  const [account, setAccount] = useState(() => accountKeyFromPath(location.pathname));

  useEffect(() => {
    setAccount(accountKeyFromPath(location.pathname));
    return onLocationChange((next) => setAccount(accountKeyFromPath(next.pathname)));
  }, []);

  return account;
}
