import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Bookmark,
  Lightbulb,
  Map,
  MessageSquare,
  Settings,
  StickyNote,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { UiSettings } from '@/data/schema';
import { useConversationDetail } from '@/features/conversations/hooks';
import { t, type MessageKey } from '@/i18n';
import { updateSettings } from '@/stores/actions';
import { useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { AnexoMark } from '@/ui/AnexoMark';
import { BookmarksPanel } from './BookmarksPanel';
import { FollowupsPanel } from './FollowupsPanel';
import { jumpToMessage } from './jump';
import { MinimapPanel } from './MinimapPanel';
import { NotesPanel } from './NotesPanel';
import { SideChatPanel } from './SideChatPanel';

const PENDING_JUMP = 'anexo:pendingJump';
const RAIL_PANEL_ID = 'ax-rail-panel';

interface PendingJump {
  conversationId: string;
  messageId?: string | null;
  messageIndex: number;
  preview: string;
  role?: string | null;
}

type RailTab = UiSettings['railTab'];

function tabElementId(tab: RailTab): string {
  return `ax-rail-tab-${tab}`;
}

function isFocusInsideHost(host: HTMLElement, railEl: HTMLElement | null): boolean {
  if (host.shadowRoot?.activeElement) {
    return true;
  }
  const active = document.activeElement;
  if (!active) return false;
  if (active === host) {
    return host.shadowRoot ? host.shadowRoot.activeElement !== null : true;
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

export function RailApp({ host }: { host: HTMLElement }) {
  const settings = useSettings();
  const openCommandCenter = useUiStore((state) => state.openCommandCenter);
  const conversationId = useCurrentConversationId();
  const { railOpen, railTab, railWidth } = settings.ui;
  const railRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<RailTab, HTMLButtonElement | null>>>({});
  const [focusOverride, setFocusOverride] = useState<{
    forActiveId: RailTab;
    tabId: RailTab;
  } | null>(null);

  let hasPendingJump = false;
  if (conversationId) {
    try {
      const raw = sessionStorage.getItem(PENDING_JUMP);
      if (raw) {
        const parsed = JSON.parse(raw) as PendingJump;
        hasPendingJump = parsed.conversationId === conversationId;
      }
    } catch {
      sessionStorage.removeItem(PENDING_JUMP);
    }
  }

  const detail = useConversationDetail(conversationId, railOpen || hasPendingJump);

  useEffect(() => {
    if (!detail.data || !conversationId || detail.data.messages.length === 0) return;
    const raw = sessionStorage.getItem(PENDING_JUMP);
    if (!raw) return;
    try {
      const pending = JSON.parse(raw) as PendingJump;
      if (pending.conversationId !== conversationId) return;
      sessionStorage.removeItem(PENDING_JUMP);
      const visibleCount = detail.data.messages.filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      ).length;
      void jumpToMessage({
        messageId: pending.messageId ?? null,
        index: pending.messageIndex,
        total: visibleCount || pending.messageIndex + 1,
        preview: pending.preview,
        role: pending.role ?? null,
      });
    } catch {
      sessionStorage.removeItem(PENDING_JUMP);
    }
  }, [detail.data, conversationId]);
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
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const path = event.composedPath();
      if (
        path.includes(host) ||
        path.some(
          (node) => node instanceof Element && node.classList.contains('ax-selection-actions'),
        )
      ) {
        return;
      }
      void updateSettings({ ui: { railOpen: false } }).catch(() => {});
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [host, railOpen]);

  useEffect(() => {
    if (!railOpen || !activeId) return;
    const onKeyDown = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.key !== 'Escape') return;
      if (event.isComposing || event.defaultPrevented) return;
      if (!isFocusInsideHost(host, railRef.current)) return;
      event.preventDefault();
      closeAndReturnFocus();
    };
    const shadow = host.shadowRoot;
    shadow?.addEventListener('keydown', onKeyDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      shadow?.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [host, railOpen, activeId, closeAndReturnFocus]);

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
