import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { browser } from 'wxt/browser';
import { forgetConversations, touchConversationActivity } from '@/gemini/conversation-cache';
import {
  detectRemovedSidebarIds,
  getSidebarSnapshot,
  isNativeHistoryGrowing,
  resetHistoryReveal,
  setOnCompleteHistoryReconciled,
  syncAccountEpoch,
} from '@/gemini/conversations';
import { createDebouncedObserver } from '@/gemini/observers';
import { accountKeyFromPath, currentAccountKey, onLocationChange } from '@/gemini/navigation';
import { getConversationId, getMessageNodes, parseConversationRoute } from '@/gemini/selectors';
import type { DbCommand } from '@/data/commands';
import { fetchDbSnapshot, watchDb } from '@/data/repository';
import { removeConversationsFromQueryCache } from '@/features/conversations/hooks';
import { conversationQueryClient } from '@/features/conversations/query-client';
import { conversationKeys } from '@/features/conversations/query-keys';
import type { Theme } from '@/data/schema';
import { getLocale, setLocale } from '@/i18n';
import { log } from '@/platform/logger';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { createNoteHighlightController } from './note-highlights';
import { OverlayApp } from './overlay/App';
import { RailApp } from './rail/App';
import { SidebarApp } from './sidebar/App';
import { applyTheme, createSurface } from './surface-host';
import { observeTheme, resolveTheme } from './theme';

const POST_SWITCH_DEFERRAL_TTL_MS = 5_000;

let booted = false;

async function waitForBody(): Promise<void> {
  if (document.body) return;
  await new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
}

export interface BootContext {
  onInvalidated?: (callback: () => void) => void;
}

export async function boot(ctx?: BootContext): Promise<void> {
  if (booted) return;
  booted = true;

  let aborted = false;
  let cleanupFn: (() => void) | null = null;
  ctx?.onInvalidated?.(() => {
    aborted = true;
    cleanupFn?.();
  });

  try {
    await waitForBody();
    if (aborted) {
      booted = false;
      return;
    }

    for (const id of ['anexo-sidebar-host', 'anexo-rail-host', 'anexo-overlay-host']) {
      document.getElementById(id)?.remove();
    }

    const surfaces = [
      createSurface('sidebar'),
      createSurface('rail'),
      createSurface('overlay'),
    ] as const;
    const [sidebar, rail, overlay] = surfaces;

    document.documentElement.append(sidebar.host, rail.host, overlay.host);

    sidebar.reactRoot.render(
      <StrictMode>
        <QueryClientProvider client={conversationQueryClient}>
          <SidebarApp host={sidebar.host} />
        </QueryClientProvider>
      </StrictMode>,
    );
    rail.reactRoot.render(
      <StrictMode>
        <QueryClientProvider client={conversationQueryClient}>
          <RailApp host={rail.host} shadow={rail.shadow} />
        </QueryClientProvider>
      </StrictMode>,
    );
    overlay.reactRoot.render(
      <QueryClientProvider client={conversationQueryClient}>
        <OverlayApp />
      </QueryClientProvider>,
    );

    const applyLocale = () => {
      for (const surface of surfaces) surface.root.lang = getLocale();
    };

    const unsubscribeDb = watchDb((db) => {
      if (db.revision < useDbStore.getState().db.revision) return;
      setLocale(db.settings.locale);
      useDbStore.getState().setDb(db);
      applyLocale();
    });

    let tornDown = false;
    const teardownEarly = () => {
      if (tornDown) return;
      tornDown = true;
      booted = false;
      unsubscribeDb();
      for (const surface of surfaces) surface.destroy();
      conversationQueryClient.clear();
    };
    cleanupFn = teardownEarly;

    try {
      const db = await fetchDbSnapshot();
      if (aborted) {
        teardownEarly();
        return;
      }
      if (db.revision >= useDbStore.getState().db.revision) {
        setLocale(db.settings.locale);
        useDbStore.getState().setDb(db);
        applyLocale();
      }
    } catch (error) {
      if (aborted) {
        teardownEarly();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      useDbStore.getState().setError(message);
      log.error('Failed to hydrate Anexo data', message);
    }

    let currentTheme: Theme = useDbStore.getState().db.settings.theme;
    const noteHighlights = createNoteHighlightController();
    const applyVisibility = () => {
      const { features } = useDbStore.getState().db.settings;
      sidebar.host.style.display = features.sidebar ? '' : 'none';
      rail.host.style.display = features.rightRail ? '' : 'none';
    };
    const syncNoteHighlights = () => {
      const { notes, settings } = useDbStore.getState().db;
      noteHighlights.sync({
        conversationId: getConversationId(),
        notes,
        enabled: settings.features.notes,
      });
    };

    const initialTheme = resolveTheme(currentTheme);
    applyTheme(surfaces, initialTheme);
    noteHighlights.setTheme(initialTheme);
    applyVisibility();
    syncNoteHighlights();

    let disposeTheme = observeTheme(currentTheme, (resolved) => {
      applyTheme(surfaces, resolved);
      noteHighlights.setTheme(resolved);
    });

    let lastNotes = useDbStore.getState().db.notes;
    let lastNotesEnabled = useDbStore.getState().db.settings.features.notes;
    const unsubscribeStore = useDbStore.subscribe((state) => {
      const theme = state.db.settings.theme;
      if (theme !== currentTheme) {
        currentTheme = theme;
        disposeTheme();
        disposeTheme = observeTheme(theme, (resolved) => {
          applyTheme(surfaces, resolved);
          noteHighlights.setTheme(resolved);
        });
        const resolved = resolveTheme(theme);
        applyTheme(surfaces, resolved);
        noteHighlights.setTheme(resolved);
      }
      applyVisibility();
      if (state.db.notes !== lastNotes || state.db.settings.features.notes !== lastNotesEnabled) {
        lastNotes = state.db.notes;
        lastNotesEnabled = state.db.settings.features.notes;
        syncNoteHighlights();
      }
    });

    // Keep React Query caches fresh as Gemini streams turns or swaps routes/sidebar history.
    let lastTranscriptSig = '';
    let lastSidebarSig = '';
    const initialSnapshot = getSidebarSnapshot();
    let lastExpandedSidebarIds: string[] =
      initialSnapshot.hasSidebar && !initialSnapshot.collapsed ? initialSnapshot.ids : [];
    let pendingIndexInvalidation = false;
    let currentAccount = currentAccountKey();
    let deferredSwitchBaseline: { ids: string[]; expiresAt: number } | null = null;
    let deferredSwitchTimer: number | null = null;
    let skipNextSidebarDiff = false;
    syncAccountEpoch(currentAccount);

    const initialRoute = parseConversationRoute();
    let lastActiveConversationId: string | null = initialRoute?.id ?? null;
    if (initialRoute) {
      void touchConversationActivity(initialRoute.id, {
        account: currentAccount,
        routeKind: initialRoute.routeKind,
        gemId: initialRoute.gemId,
      });
    }

    const clearDeferredSwitchBaseline = () => {
      deferredSwitchBaseline = null;
      if (deferredSwitchTimer !== null) {
        window.clearTimeout(deferredSwitchTimer);
        deferredSwitchTimer = null;
      }
    };

    const sameSidebarIds = (a: readonly string[], b: readonly string[]): boolean => {
      if (a.length === 0 || a.length !== b.length) return false;
      const set = new Set(a);
      return b.every((id) => set.has(id));
    };

    const handleAccountChange = (nextAccount: string) => {
      if (nextAccount === currentAccount) return;
      // Sidebar rows and assignments from the previous account say nothing
      // about this one. Reset the diff baselines instead of reconciling them.
      const previousBaselineIds = lastExpandedSidebarIds;
      clearDeferredSwitchBaseline();
      currentAccount = nextAccount;
      lastExpandedSidebarIds = [];
      lastSidebarSig = '';
      lastTranscriptSig = '';
      pendingIndexInvalidation = false;
      skipNextSidebarDiff = true;
      resetHistoryReveal();
      syncAccountEpoch(nextAccount, previousBaselineIds);
      void conversationQueryClient.cancelQueries({ queryKey: conversationKeys.index });
      void conversationQueryClient.cancelQueries({ queryKey: conversationKeys.searchPrefix });

      const snapshot = getSidebarSnapshot();
      if (sameSidebarIds(previousBaselineIds, snapshot.ids)) {
        // Gemini updated the URL before swapping bard-sidenav rows. Defer the
        // first post-switch live scrape until outgoing rows clear, swap, or time out.
        deferredSwitchBaseline = {
          ids: previousBaselineIds,
          expiresAt: Date.now() + POST_SWITCH_DEFERRAL_TTL_MS,
        };
        deferredSwitchTimer = window.setTimeout(() => {
          deferredSwitchTimer = null;
          if (deferredSwitchBaseline === null) return;
          deferredSwitchBaseline = null;
          skipNextSidebarDiff = false;
          void conversationQueryClient.invalidateQueries({ queryKey: conversationKeys.index });
        }, POST_SWITCH_DEFERRAL_TTL_MS);
        return;
      }
      void conversationQueryClient.invalidateQueries({ queryKey: conversationKeys.index });
    };

    const unsubscribeLocation = onLocationChange((next) => {
      const nextAccount = accountKeyFromPath(next.pathname);
      handleAccountChange(nextAccount);
      const nextRoute = parseConversationRoute(next.href);
      const nextId = nextRoute?.id ?? null;
      if (nextRoute && nextId !== lastActiveConversationId) {
        lastActiveConversationId = nextId;
        void touchConversationActivity(nextRoute.id, {
          account: nextAccount,
          routeKind: nextRoute.routeKind,
          gemId: nextRoute.gemId,
        });
      } else if (!nextRoute) {
        lastActiveConversationId = null;
      }
      syncNoteHighlights();
    });

    const unfileRemovedConversations = (ids: readonly string[]) => {
      const assigned = useDbStore.getState().db.conversationFolders;
      const commands: DbCommand[] = ids
        .filter((id) => Object.hasOwn(assigned, id))
        .map((conversationId) => ({ kind: 'conversation/move', conversationId, folderId: null }));
      if (commands.length === 0) return;
      const command: DbCommand =
        commands.length === 1 ? commands[0]! : { kind: 'batch/apply', commands };
      void dispatchAndCommit(command).catch((error) => {
        log.debug('Failed to unfile removed Gemini conversations', error);
      });
    };

    const reconcileRemovedConversations = (removedIds: readonly string[]) => {
      if (removedIds.length === 0) return;
      void forgetConversations(removedIds, currentAccount);
      removeConversationsFromQueryCache(conversationQueryClient, removedIds);
    };

    setOnCompleteHistoryReconciled((_account, staleIds) => {
      if (staleIds.length === 0) return;
      // The adapter already scoped staleIds to the reconciled account, so
      // assignments owned by another account are never touched here.
      removeConversationsFromQueryCache(conversationQueryClient, staleIds);
      unfileRemovedConversations(staleIds);
    });

    const unsubscribeUi = useUiStore.subscribe((state) => {
      const indexOpen = state.organizerOpen || state.boardOpen || state.paletteOpen;
      if (!indexOpen && pendingIndexInvalidation && !isNativeHistoryGrowing()) {
        pendingIndexInvalidation = false;
        void conversationQueryClient.invalidateQueries({ queryKey: conversationKeys.index });
      }
    });
    const domObserver = createDebouncedObserver(
      document.body,
      () => {
        const account = currentAccountKey();
        const accountSwitched = account !== currentAccount;
        if (accountSwitched) {
          handleAccountChange(account);
        }
        // Keep rail transcript detail and note highlights fresh independently
        // of post-switch sidebar deferral or diff suppression.
        const id = getConversationId();
        const nodes = getMessageNodes();
        let totalLen = 0;
        for (const node of nodes) totalLen += node.textContent?.length ?? 0;
        const transcriptSig = `${id ?? ''}:${nodes.length}:${totalLen}`;
        if (transcriptSig !== lastTranscriptSig) {
          const conversationChanged = id !== lastActiveConversationId;
          lastTranscriptSig = transcriptSig;
          if (id) {
            lastActiveConversationId = id;
            void conversationQueryClient.invalidateQueries({
              queryKey: conversationKeys.detail(id),
            });
            if (conversationChanged || nodes.length > 0) {
              const route = parseConversationRoute();
              void touchConversationActivity(id, {
                account,
                routeKind: route?.routeKind,
                gemId: route?.gemId,
              });
            }
          } else {
            lastActiveConversationId = null;
          }
          syncNoteHighlights();
        } else if (noteHighlights.hasDetachedRanges()) {
          noteHighlights.refresh();
        }
        if (accountSwitched) {
          return;
        }
        const snapshot = getSidebarSnapshot();
        if (deferredSwitchBaseline !== null) {
          const expired = Date.now() >= deferredSwitchBaseline.expiresAt;
          if (!expired && sameSidebarIds(deferredSwitchBaseline.ids, snapshot.ids)) {
            return;
          }
          clearDeferredSwitchBaseline();
          skipNextSidebarDiff = false;
          void conversationQueryClient.invalidateQueries({ queryKey: conversationKeys.index });
          return;
        }
        if (skipNextSidebarDiff) {
          skipNextSidebarDiff = false;
          return;
        }
        const historyGrowing = isNativeHistoryGrowing();
        if (!historyGrowing) {
          const removedIds = detectRemovedSidebarIds(
            lastExpandedSidebarIds,
            snapshot.ids,
            snapshot.collapsed || !snapshot.hasSidebar,
          );
          if (
            !snapshot.collapsed &&
            snapshot.hasSidebar &&
            (snapshot.ids.length > 0 ||
              (lastExpandedSidebarIds.length === 1 && snapshot.ids.length === 0))
          ) {
            lastExpandedSidebarIds = snapshot.ids;
          }
          if (removedIds.length > 0) {
            reconcileRemovedConversations(removedIds);
          }
        }
        const rowsSig = snapshot.signature;
        // A collapsed Gemini sidebar removes its rows from the DOM. When the
        // open transcript appears, refresh the index once so the current chat
        // is added and cached even without sidebar rows.
        const transcriptFallback = rowsSig === '' && nodes.length > 0 ? 'current' : '';
        const sidebarSig = `${id ?? ''}:${rowsSig}:${transcriptFallback}`;
        if (sidebarSig !== lastSidebarSig) {
          lastSidebarSig = sidebarSig;
          // Older-history paging grows the native list. Refetching then would
          // reset the infinite pages the organizer just loaded, so defer
          // invalidation while a surface is showing the index.
          const ui = useUiStore.getState();
          const indexOpen = ui.organizerOpen || ui.boardOpen || ui.paletteOpen;
          if (!historyGrowing) {
            if (indexOpen) {
              pendingIndexInvalidation = true;
            } else {
              pendingIndexInvalidation = false;
              void conversationQueryClient.invalidateQueries({ queryKey: conversationKeys.index });
            }
          }
        }
      },
      {
        debounceMs: 400,
        characterData: true,
        // Gemini can bind conversation ids (data-conversation-id/jslog/href) a
        // tick after inserting a history row, and collapsedSidebar() checks the
        // `collapsed` class on bard-sidenav, so child-list mutations alone miss
        // late-bound ids and CSS-only collapse transitions.
        attributes: true,
        attributeFilter: [
          'data-conversation-id',
          'jslog',
          'href',
          'aria-current',
          'data-test-id',
          'data-testid',
          'class',
        ],
      },
    );
    domObserver.start();

    const onRuntimeMessage = (message: unknown) => {
      if (message === null || typeof message !== 'object') return;
      const type = (message as { type?: unknown }).type;
      if (type === 'ui:openCommandCenter') useUiStore.getState().openCommandCenter();
      else if (type === 'ui:openPalette') useUiStore.getState().openPalette();
    };
    browser.runtime?.onMessage?.addListener(onRuntimeMessage);

    let cleaned = false;
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      cleanup();
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      booted = false;
      window.removeEventListener('pagehide', onPageHide);
      clearDeferredSwitchBaseline();
      setOnCompleteHistoryReconciled(null);
      unsubscribeLocation();
      domObserver.stop();
      unsubscribeUi();
      unsubscribeDb();
      unsubscribeStore();
      disposeTheme();
      noteHighlights.destroy();
      try {
        browser.runtime?.onMessage?.removeListener(onRuntimeMessage);
      } catch {
        // Extension context may already be invalidated during reload teardown.
      }
      for (const surface of surfaces) surface.destroy();
      conversationQueryClient.clear();
    };
    cleanupFn = cleanup;

    window.addEventListener('pagehide', onPageHide);

    log.debug('Anexo booted', { conversationId: getConversationId() });
  } catch (error) {
    booted = false;
    log.error('Anexo failed to boot', error);
  }
}
