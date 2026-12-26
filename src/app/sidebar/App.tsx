import { useEffect, useRef, useState } from 'react';
import { LayoutGrid, Search, Settings, X } from 'lucide-react';
import { onLocationChange } from '@/gemini/navigation';
import { getConversationId } from '@/gemini/selectors';
import { t } from '@/i18n';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { getSurfaceShadowRoot } from '@/app/surface-host';
import { AnexoMark, SessionLauncherMark } from '@/ui/AnexoMark';
import { formatShortcut } from '@/ui/shortcuts';
import { isTrustedUserEvent } from '@/ui/trusted-events';
import { getFocusableElements, hasActiveModalLayer, useFocusLayer } from '@/ui/use-dialog-focus';
import { SidebarBody } from './SidebarBody';
import { takePendingFolderAssignment } from './pending-folder';

const PANEL_ID = 'anexo-organizer-panel';
const EDGE = 8;
const LAUNCHER_SIZE = 40;
const LAUNCHER_GAP = 8;
const PANEL_GAP = 8;
const PANEL_WIDTH = 340;
const FALLBACK_TOP = 76;
const FALLBACK_RIGHT = 12;
const HOST_SELECTOR = '#anexo-sidebar-host, #anexo-rail-host, #anexo-overlay-host';

interface DrawerAnchor {
  top: number;
  right: number;
  viewportWidth: number;
  viewportHeight: number;
}

/**
 * Gemini's top bar is about 64px tall. Anchor below its Share control when one
 * is rendered, and fall back to a fixed offset under the top bar otherwise.
 */
function findShareButton(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>('button[aria-label], a[aria-label]');
  for (const element of candidates) {
    if (element.closest(HOST_SELECTOR)) continue;
    const label = (element.getAttribute('aria-label') ?? '').trim();
    if (!/^share\b/i.test(label)) continue;
    const rect = element.getBoundingClientRect();
    // Gemini also renders Share buttons on message action rows. Only anchor to
    // one in the top-bar zone so the launcher cannot land mid-transcript.
    if (rect.width > 0 && rect.height > 0 && rect.top < 140) return element;
  }
  return null;
}

function readAnchor(): DrawerAnchor {
  const button = findShareButton();
  if (button) {
    const rect = button.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        top: Math.max(EDGE, Math.round(rect.bottom)),
        right: Math.max(EDGE, Math.round(window.innerWidth - rect.right)),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    }
  }

  return {
    top: FALLBACK_TOP,
    right: FALLBACK_RIGHT,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

function useDrawerAnchor(): DrawerAnchor {
  const [anchor, setAnchor] = useState<DrawerAnchor>(readAnchor);

  useEffect(() => {
    const update = () => {
      setAnchor((current) => {
        const next = readAnchor();
        return current.top === next.top &&
          current.right === next.right &&
          current.viewportWidth === next.viewportWidth &&
          current.viewportHeight === next.viewportHeight
          ? current
          : next;
      });
    };

    update();
    const timer = window.setInterval(update, 750);
    window.addEventListener('resize', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', update);
    };
  }, []);

  return anchor;
}

export function SidebarApp({ host }: { host: HTMLElement }) {
  const settings = useSettings();
  const hydrated = useDbStore((state) => state.hydrated);
  const features = settings.features;
  const openCommandCenter = useUiStore((state) => state.openCommandCenter);
  const openBoard = useUiStore((state) => state.openBoard);
  const openPalette = useUiStore((state) => state.openPalette);
  const setOrganizerOpen = useUiStore((state) => state.setOrganizerOpen);
  const organizerRequest = useUiStore((state) => state.organizerRequest);
  const anchor = useDrawerAnchor();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const panelRef = useRef<HTMLElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);

  const drawerFocus = useFocusLayer({
    containerRef: panelRef,
    onClose: () => setOpen(false),
    active: open,
    trapFocus: false,
    returnFocusTo: launcherRef,
  });

  useEffect(() => {
    if (!organizerRequest) return;
    if (openRef.current) {
      const panel = panelRef.current;
      if (panel) getFocusableElements(panel)[0]?.focus();
    } else {
      setOpen(true);
    }
  }, [organizerRequest]);

  useEffect(() => {
    // The lifecycle observer uses this to avoid resetting a paged index.
    setOrganizerOpen(open);
    return () => setOrganizerOpen(false);
  }, [open, setOrganizerOpen]);

  useEffect(() => {
    host.style.display = features.sidebar ? '' : 'none';
  }, [host, features.sidebar]);

  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;

    const assignPendingFolder = async () => {
      // Read the URL and the folder table at event time instead of from a
      // render snapshot. A pending record can outlive a stale render, and
      // reading them here keeps this subscription stable across DB writes.
      const conversationId = getConversationId();
      if (!conversationId) return;
      const folderId = await takePendingFolderAssignment(conversationId);
      if (cancelled || !folderId) return;
      const db = useDbStore.getState().db;
      if (db.conversationFolders[conversationId] || !db.folders[folderId]) return;
      await dispatchAndCommit({ kind: 'conversation/move', conversationId, folderId }).catch(
        () => {},
      );
    };

    void assignPendingFolder();
    const unsubscribe = onLocationChange(() => {
      void assignPendingFolder();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [hydrated]);

  useEffect(() => {
    if (!open) return;

    const root = panelRef.current?.getRootNode() ?? launcherRef.current?.getRootNode();
    const shadowRoot =
      root instanceof ShadowRoot ? root : (getSurfaceShadowRoot(host) ?? host.shadowRoot);

    const isInside = (path: EventTarget[]) => {
      if (panelRef.current && path.includes(panelRef.current)) return true;
      if (launcherRef.current && path.includes(launcherRef.current)) return true;
      // Row menus are portaled out of the drawer to keep viewport positioning,
      // so clicks inside them must not count as outside clicks.
      return path.some(
        (node) =>
          node instanceof Element &&
          (node.classList.contains('ax-conv-menu') || node.classList.contains('ax-folder-menu')),
      );
    };

    const closeDrawer = () => {
      drawerFocus.skipNextRestore();
      setOpen(false);
    };

    const onShadowPointerDown = (event: Event) => {
      if (!isTrustedUserEvent(event)) return;
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      if (hasActiveModalLayer()) return;
      if (isInside(event.composedPath())) return;
      closeDrawer();
    };

    const onDocumentPointerDown = (event: PointerEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.button !== 0) return;
      if (hasActiveModalLayer()) return;
      const path = event.composedPath();
      if (shadowRoot && path.includes(shadowRoot.host)) return;
      if (isInside(path)) return;
      closeDrawer();
    };

    shadowRoot?.addEventListener('pointerdown', onShadowPointerDown, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      shadowRoot?.removeEventListener('pointerdown', onShadowPointerDown, true);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, [drawerFocus, host, open]);

  if (!features.sidebar) return null;

  const railOpen = features.rightRail && settings.ui.railOpen;
  const preferredPanelRight = railOpen ? 12 + settings.ui.railWidth + 12 : 68;
  const panelRight = anchor.viewportWidth - preferredPanelRight >= 280 ? preferredPanelRight : 68;
  const panelWidth = Math.max(220, Math.min(PANEL_WIDTH, anchor.viewportWidth - panelRight - EDGE));
  const panelTop = anchor.top + LAUNCHER_GAP + LAUNCHER_SIZE + PANEL_GAP;
  const panelHeight = Math.max(220, anchor.viewportHeight - panelTop - 16);
  const label = t(open ? 'sidebar.closeOrganizer' : 'sidebar.openOrganizer');

  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        className="ax-sidebar-launcher"
        data-open={open}
        style={{ top: anchor.top + LAUNCHER_GAP, right: anchor.right }}
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-controls={PANEL_ID}
        onClick={() => setOpen((value) => !value)}
      >
        <SessionLauncherMark size={22} open={open} className="ax-sidebar-launcher__mark" />
      </button>

      <aside
        ref={panelRef}
        id={PANEL_ID}
        className="ax-sidebar ax-sidebar--drawer"
        data-open={open}
        aria-hidden={!open}
        inert={!open || undefined}
        aria-label={t('sidebar.title')}
        style={{
          top: panelTop,
          right: panelRight,
          width: panelWidth,
          maxHeight: panelHeight,
        }}
      >
        <div className="ax-sidebar__header">
          <div className="ax-sidebar__brand">
            <AnexoMark />
            <span className="ax-sidebar__title">{t('sidebar.title')}</span>
          </div>
          <button
            type="button"
            className="ax-icon-btn"
            title={`${t('palette.title')} (${formatShortcut('⌘⇧K', 'Ctrl+Shift+K')})`}
            aria-label={t('palette.title')}
            onClick={() => {
              drawerFocus.handoffToNextLayer(launcherRef.current);
              setOpen(false);
              openPalette();
            }}
          >
            <Search size={15} />
          </button>
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.openBoard')}
            aria-label={t('sidebar.openBoard')}
            onClick={() => {
              drawerFocus.handoffToNextLayer(launcherRef.current);
              setOpen(false);
              openBoard();
            }}
          >
            <LayoutGrid size={15} />
          </button>
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.openSettings')}
            aria-label={t('sidebar.openSettings')}
            onClick={() => {
              drawerFocus.handoffToNextLayer(launcherRef.current);
              setOpen(false);
              openCommandCenter();
            }}
          >
            <Settings size={15} />
          </button>
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.closeOrganizer')}
            aria-label={t('sidebar.closeOrganizer')}
            onClick={() => setOpen(false)}
          >
            <X size={15} />
          </button>
        </div>

        <SidebarBody open={open} />
      </aside>
    </>
  );
}
