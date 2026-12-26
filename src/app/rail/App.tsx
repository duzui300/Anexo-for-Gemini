import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Bookmark,
  Download,
  Lightbulb,
  Map,
  MessageSquare,
  Printer,
  Settings,
  StickyNote,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { UiSettings } from '@/data/schema';
import { useConversationDetail } from '@/features/conversations/hooks';
import { exportOpenConversation, type ExportFormat } from '@/features/export/open-chat-export';
import { t, type MessageKey } from '@/i18n';
import { updateSettings } from '@/stores/actions';
import { useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { getSurfaceShadowRoot } from '@/app/surface-host';
import { AnexoMark } from '@/ui/AnexoMark';
import { isTrustedUserEvent } from '@/ui/trusted-events';
import { hasActiveModalLayer, isValidReturnTarget } from '@/ui/use-dialog-focus';
import { useMenuKeyboard } from '@/ui/use-menu-keyboard';
import { BookmarksPanel } from './BookmarksPanel';
import { FollowupsPanel } from './FollowupsPanel';
import { jumpToMessage } from './jump';
import { MinimapPanel } from './MinimapPanel';
import { NotesPanel } from './NotesPanel';
import { clearPendingJump, peekPendingJump, takePendingJump } from './pending-jump';
import { SideChatPanel } from './SideChatPanel';

const RAIL_PANEL_ID = 'ax-rail-panel';
const RAIL_EXPORT_MENU_ID = 'ax-rail-export-menu';

type RailTab = UiSettings['railTab'];

function tabElementId(tab: RailTab): string {
  return `ax-rail-tab-${tab}`;
}

function resolveHostShadow(host: HTMLElement, shadow?: ShadowRoot | null): ShadowRoot | null {
  return shadow ?? getSurfaceShadowRoot(host) ?? host.shadowRoot;
}

function isFocusInsideHost(
  host: HTMLElement,
  railEl: HTMLElement | null,
  shadow?: ShadowRoot | null,
): boolean {
  const resolvedShadow = resolveHostShadow(host, shadow);
  if (resolvedShadow?.activeElement) {
    return true;
  }
  const active = document.activeElement;
  if (!active) return false;
  if (active === host) {
    return resolvedShadow ? resolvedShadow.activeElement !== null : true;
  }
  if (host.contains(active)) return true;
  if (railEl && railEl.contains(active)) return true;
  return false;
}

const TABS: { id: RailTab; label: MessageKey; icon: LucideIcon }[] = [
  { id: 'minimap', label: 'rail.minimap', icon: Map },
  { id: 'bookmarks', label: 'rail.bookmarks', icon: Bookmark },
  { id: 'notes', label: 'rail.notes', icon: StickyNote },
  { id: 'sideChat', label: 'rail.sideChat', icon: MessageSquare },
  { id: 'followups', label: 'rail.followups', icon: Lightbulb },
];

function RailBody({ tab }: { tab: RailTab }) {
  if (tab === 'minimap') return <MinimapPanel />;
  if (tab === 'bookmarks') return <BookmarksPanel />;
  if (tab === 'notes') return <NotesPanel />;
  if (tab === 'followups') return <FollowupsPanel />;
  return <SideChatPanel />;
}

export function RailApp({ host, shadow }: { host: HTMLElement; shadow?: ShadowRoot | null }) {
  const settings = useSettings();
  const openCommandCenter = useUiStore((state) => state.openCommandCenter);
  const conversationId = useCurrentConversationId();
  const { railOpen, railTab, railWidth } = settings.ui;
  const railRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<RailTab, HTMLButtonElement | null>>>({});
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [focusOverride, setFocusOverride] = useState<{
    forActiveId: RailTab;
    tabId: RailTab;
  } | null>(null);
  const canExport = settings.features.export && Boolean(conversationId);

  const [pendingJumpConversationId, setPendingJumpConversationId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPendingJumpConversationId(null);
    if (!conversationId) return;

    void peekPendingJump().then((pending) => {
      if (cancelled || !pending) return;
      if (pending.conversationId === conversationId) {
        setPendingJumpConversationId(conversationId);
      } else {
        void clearPendingJump();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const hasPendingJump = Boolean(conversationId && pendingJumpConversationId === conversationId);
  const detail = useConversationDetail(conversationId, railOpen || hasPendingJump);

  useEffect(() => {
    if (!hasPendingJump || !detail.data || !conversationId || detail.data.messages.length === 0) {
      return;
    }
    let cancelled = false;
    const visibleCount = detail.data.messages.filter(
      (message) => message.role === 'user' || message.role === 'assistant',
    ).length;

    void takePendingJump(conversationId).then((pending) => {
      if (cancelled) return;
      setPendingJumpConversationId(null);
      if (!pending || pending.conversationId !== conversationId) return;
      void jumpToMessage({
        messageId: pending.messageId ?? null,
        index: pending.messageIndex,
        total: visibleCount || pending.messageIndex + 1,
        preview: pending.preview,
        role: pending.role ?? null,
        ...(pending.passageAnchor ? { passageAnchor: true } : {}),
      });
    });

    return () => {
      cancelled = true;
    };
  }, [hasPendingJump, detail.data, conversationId]);
  const availableTabs = TABS.filter((tab) => {
    if (tab.id === 'minimap') return settings.features.minimap;
    if (tab.id === 'bookmarks') return settings.features.bookmarks;
    if (tab.id === 'notes') return settings.features.notes;
    if (tab.id === 'followups') return settings.features.followUps !== 'off';
    return true;
  });
  const active = availableTabs.find((tab) => tab.id === railTab) ?? availableTabs[0] ?? null;
  const hasTools = active !== null;
  const activeId = active?.id ?? null;

  const closeAndReturnFocus = useCallback(() => {
    setFocusOverride(null);
    if (activeId) {
      tabRefs.current[activeId]?.focus();
    }
    void updateSettings({ ui: { railOpen: false } }).catch(() => {});
  }, [activeId]);

  useEffect(() => {
    host.style.width = railOpen ? `${railWidth}px` : '44px';
    host.dataset.open = String(railOpen);
    host.style.display = settings.features.rightRail && hasTools ? '' : 'none';
  }, [host, railOpen, railWidth, settings.features.rightRail, hasTools]);

  useEffect(() => {
    if (!railOpen) return;
    const overlayHost = document.getElementById('anexo-overlay-host');
    const overlayShadow = overlayHost
      ? (getSurfaceShadowRoot(overlayHost) ?? overlayHost.shadowRoot)
      : null;

    const isSelectionActionPath = (path: EventTarget[]) =>
      path.some(
        (node) => node instanceof Element && node.classList.contains('ax-selection-actions'),
      );

    const closeRail = () => {
      void updateSettings({ ui: { railOpen: false } }).catch(() => {});
    };

    const onOverlayPointerDown = (event: Event) => {
      if (!isTrustedUserEvent(event)) return;
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      if (hasActiveModalLayer()) return;
      if (isSelectionActionPath(event.composedPath())) return;
      closeRail();
    };

    const onDocumentPointerDown = (event: PointerEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.button !== 0) return;
      if (hasActiveModalLayer()) return;
      const path = event.composedPath();
      if (path.includes(host)) return;
      if (overlayShadow && path.includes(overlayShadow.host)) return;
      if (isSelectionActionPath(path)) return;
      closeRail();
    };

    overlayShadow?.addEventListener('pointerdown', onOverlayPointerDown, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      overlayShadow?.removeEventListener('pointerdown', onOverlayPointerDown, true);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, [host, railOpen]);

  useEffect(() => {
    if (!railOpen || !activeId) return;
    const resolvedShadow = resolveHostShadow(host, shadow);
    const onKeyDown = (event: Event) => {
      if (!isTrustedUserEvent(event)) return;
      if (!(event instanceof KeyboardEvent)) return;
      if (event.key !== 'Escape') return;
      if (event.isComposing || event.defaultPrevented) return;
      if (hasActiveModalLayer()) return;
      if (!isFocusInsideHost(host, railRef.current, resolvedShadow)) return;
      event.preventDefault();
      closeAndReturnFocus();
    };
    resolvedShadow?.addEventListener('keydown', onKeyDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      resolvedShadow?.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [host, shadow, railOpen, activeId, closeAndReturnFocus]);

  useEffect(() => {
    if (!railOpen || !canExport) {
      setExportMenuOpen(false);
    }
  }, [railOpen, canExport]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const resolvedShadow = resolveHostShadow(host, shadow);
    const isInsideExportWrap = (path: EventTarget[]) =>
      path.some(
        (node) => node instanceof Element && node.classList.contains('ax-rail__export-wrap'),
      );

    const onShadowPointerDown = (event: Event) => {
      if (!isTrustedUserEvent(event)) return;
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      if (!isInsideExportWrap(event.composedPath())) setExportMenuOpen(false);
    };

    const onDocumentPointerDown = (event: PointerEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.button !== 0) return;
      const path = event.composedPath();
      if (resolvedShadow && path.includes(resolvedShadow.host)) return;
      if (!isInsideExportWrap(path)) setExportMenuOpen(false);
    };

    resolvedShadow?.addEventListener('pointerdown', onShadowPointerDown, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      resolvedShadow?.removeEventListener('pointerdown', onShadowPointerDown, true);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, [exportMenuOpen, host, shadow]);

  useMenuKeyboard({
    menuRef: exportMenuRef,
    open: exportMenuOpen && railOpen && canExport,
    onClose: () => setExportMenuOpen(false),
    returnFocusTo: exportButtonRef,
  });

  const runRailExport = async (format: ExportFormat) => {
    if (exporting || !conversationId) return;
    setExportMenuOpen(false);
    const trigger = exportButtonRef.current;
    if (isValidReturnTarget(trigger)) {
      trigger.focus();
    }
    setExporting(true);
    try {
      await exportOpenConversation({ conversationId, format });
    } finally {
      setExporting(false);
    }
  };

  if (!settings.features.rightRail || !active) return null;

  const orientation = railOpen ? 'horizontal' : 'vertical';
  const tabstopId =
    focusOverride &&
    focusOverride.forActiveId === active.id &&
    availableTabs.some((tab) => tab.id === focusOverride.tabId)
      ? focusOverride.tabId
      : active.id;

  const selectTab = (tab: RailTab) => {
    setFocusOverride(null);
    const nextOpen = railTab === tab ? !railOpen : true;
    void updateSettings({ ui: { railTab: tab, railOpen: nextOpen } }).catch(() => {});
  };

  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (availableTabs.length === 0) return;

    const targetTab =
      event.target instanceof HTMLElement
        ? (event.target.closest<HTMLElement>('[role="tab"]')?.dataset.tabId as RailTab | undefined)
        : undefined;
    const currentIndex = availableTabs.findIndex((tab) => tab.id === (targetTab ?? tabstopId));
    const startIndex = currentIndex >= 0 ? currentIndex : 0;

    let nextIndex: number | null = null;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = availableTabs.length - 1;
    } else if (orientation === 'horizontal') {
      if (event.key === 'ArrowRight') {
        nextIndex = (startIndex + 1) % availableTabs.length;
      } else if (event.key === 'ArrowLeft') {
        nextIndex = (startIndex - 1 + availableTabs.length) % availableTabs.length;
      }
    } else {
      if (event.key === 'ArrowDown') {
        nextIndex = (startIndex + 1) % availableTabs.length;
      } else if (event.key === 'ArrowUp') {
        nextIndex = (startIndex - 1 + availableTabs.length) % availableTabs.length;
      }
    }

    if (nextIndex === null) return;
    const nextTab = availableTabs[nextIndex];
    if (!nextTab) return;
    event.preventDefault();
    setFocusOverride({ forActiveId: active.id, tabId: nextTab.id });
    tabRefs.current[nextTab.id]?.focus();
  };

  return (
    <div ref={railRef} className={`ax-rail${railOpen ? ' ax-rail--open' : ''}`}>
      <div
        className="ax-rail__whisker"
        role="tablist"
        aria-orientation={orientation}
        aria-label="Anexo tools"
        onKeyDown={onTabListKeyDown}
      >
        {availableTabs.map((tab) => {
          const Icon = tab.icon;
          const isTabstop = tab.id === tabstopId;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[tab.id] = node;
              }}
              id={tabElementId(tab.id)}
              type="button"
              role="tab"
              tabIndex={isTabstop ? 0 : -1}
              aria-selected={railOpen && active.id === tab.id}
              aria-controls={RAIL_PANEL_ID}
              aria-label={t(tab.label)}
              title={t(tab.label)}
              className="ax-whisker-tab"
              data-tab-id={tab.id}
              data-active={railOpen && active.id === tab.id}
              onFocus={() => setFocusOverride({ forActiveId: active.id, tabId: tab.id })}
              onClick={() => selectTab(tab.id)}
            >
              <Icon size={15} />
            </button>
          );
        })}
      </div>

      {railOpen ? (
        <section
          id={RAIL_PANEL_ID}
          role="tabpanel"
          aria-labelledby={tabElementId(active.id)}
          className="ax-rail__panel"
          data-tab={active.id}
        >
          <div className="ax-rail__header">
            <span className="ax-rail__title">{t(active.label)}</span>
            <div className="ax-rail__header-actions">
              {canExport ? (
                <div className="ax-rail__export-wrap">
                  <button
                    ref={exportButtonRef}
                    type="button"
                    className="ax-icon-btn"
                    title={t('rail.export')}
                    aria-label={t('rail.export')}
                    aria-haspopup="menu"
                    aria-expanded={exportMenuOpen}
                    aria-controls={exportMenuOpen ? RAIL_EXPORT_MENU_ID : undefined}
                    disabled={exporting}
                    onClick={() => setExportMenuOpen((current) => !current)}
                  >
                    <Download size={14} />
                  </button>
                  {exportMenuOpen ? (
                    <div
                      ref={exportMenuRef}
                      id={RAIL_EXPORT_MENU_ID}
                      className="ax-rail-export-menu"
                      role="menu"
                      aria-label={t('rail.export')}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exporting}
                        onClick={() => void runRailExport('md')}
                      >
                        <Download size={12} />
                        {exporting ? t('sidebar.exporting') : t('sidebar.exportMarkdown')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exporting}
                        onClick={() => void runRailExport('html')}
                      >
                        <Download size={12} />
                        {exporting ? t('sidebar.exporting') : t('sidebar.exportHtml')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exporting}
                        onClick={() => void runRailExport('pdf')}
                      >
                        <Printer size={12} />
                        {exporting ? t('sidebar.exporting') : t('sidebar.exportPdf')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <button
                type="button"
                className="ax-icon-btn"
                title={t('rail.close')}
                aria-label={t('rail.close')}
                onClick={closeAndReturnFocus}
              >
                <X size={15} />
              </button>
            </div>
          </div>
          <div className="ax-rail__body">
            <RailBody tab={active.id} />
          </div>
          <div className="ax-rail__footer">
            <span className="ax-rail__footer-brand">
              <AnexoMark size={20} />
              {t('rail.footer')}
            </span>
            <button
              type="button"
              className="ax-icon-btn"
              title={t('overlay.openSettings')}
              aria-label={t('overlay.openSettings')}
              onClick={() => openCommandCenter()}
            >
              <Settings size={14} />
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
