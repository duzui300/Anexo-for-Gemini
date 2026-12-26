import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckSquare, Download, MoreHorizontal, Plus, Printer, Square } from 'lucide-react';
import { GeminiApiError, type ConversationPageStatus } from '@/gemini/conversations';
import { buildConversationUrl, buildConversationUrlForAccount } from '@/gemini/navigation';
import { getConversationId } from '@/gemini/selectors';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { Folder } from '@/data/schema';
import type { ConversationMatchSource } from '@/domain/conversation-search';
import { folderColor } from '@/domain/folder-colors';
import { buildFolderTree, flattenFolderTree } from '@/domain/folder-tree';
import { groupByTimeBucket, type TimeBucket } from '@/domain/time-buckets';
import {
  isPaginationPausedStatus,
  useConversationIndexPageStatus,
} from '@/features/conversations/hooks';
import { exportOpenConversation, type ExportFormat } from '@/features/export/open-chat-export';
import type { ConversationSummary } from '@/types/conversation';
import { t, type MessageKey } from '@/i18n';
import { dispatchAndCommit } from '@/stores/actions';
import { isValidReturnTarget } from '@/ui/use-dialog-focus';
import { useMenuKeyboard } from '@/ui/use-menu-keyboard';
import type { FolderSelection } from './FolderSection';
import { clearPendingFolderForNewChat, rememberFolderForNewChat } from './pending-folder';

const CONV_MENU_ID = 'ax-conv-menu';

export const TIME_KEYS: Record<TimeBucket, MessageKey> = {
  today: 'time.today',
  yesterday: 'time.yesterday',
  previousWeek: 'time.previousWeek',
  previousMonth: 'time.previousMonth',
  older: 'time.older',
};

export const MATCH_SOURCE_KEYS: Record<Exclude<ConversationMatchSource, 'title'>, MessageKey> = {
  folder: 'search.matchFolder',
  note: 'search.matchNote',
  bookmark: 'search.matchBookmark',
};

function errorMessage(error: unknown): string {
  if (error instanceof GeminiApiError) {
    if (error.status === 401) return t('sidebar.signIn');
    if (error.status === 429) return t('sidebar.rateLimited');
  }
  return t('sidebar.loadFailed');
}

interface ConversationSectionProps {
  items: ConversationSummary[];
  total: number | null;
  loading: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  pageStatus?: ConversationPageStatus | null;
  onLoadMore: () => void;
  onRetry: () => void;
  searchQuery: string;
  matchSources?: ReadonlyMap<string, ConversationMatchSource>;
  selected: FolderSelection;
  knownConversationIds: string[];
  folders: Record<string, Folder>;
  assignments: Record<string, string>;
  bulkEnabled: boolean;
  exportEnabled: boolean;
}

export function ConversationSection({
  items,
  total,
  loading,
  error,
  hasNextPage,
  isFetchingNextPage,
  pageStatus,
  onLoadMore,
  onRetry,
  searchQuery,
  matchSources,
  selected,
  knownConversationIds,
  folders,
  assignments,
  bulkEnabled,
  exportEnabled,
}: ConversationSectionProps) {
  const currentConversationId = useCurrentConversationId();
  const [menuId, setMenuId] = useState<string | null>(null);
  const [menuContainer, setMenuContainer] = useState<DocumentFragment | HTMLElement | null>(null);
  const [menuPlacement, setMenuPlacement] = useState({
    top: 0,
    left: 0,
    up: false,
    maxHeight: 320,
  });
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState('unfiled');
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef(onLoadMore);
  loadMoreRef.current = onLoadMore;
  const observedPageStatus = useConversationIndexPageStatus();
  const effectivePageStatus = searchQuery
    ? null
    : pageStatus !== undefined
      ? pageStatus
      : observedPageStatus;
  const paginationPaused = isPaginationPausedStatus(effectivePageStatus);

  const folderOptions = useMemo(
    () => flattenFolderTree(buildFolderTree(folders), new Set()),
    [folders],
  );
  const groups = useMemo(() => groupByTimeBucket(items, (item) => item.updateTime), [items]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage || paginationPaused) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { rootMargin: '240px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // The sentinel is re-rendered after each page; re-observe the new node.
  }, [hasNextPage, items.length, paginationPaused]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage || paginationPaused) return;
    const scroller = node.closest('.ax-conv-section');
    if (!(scroller instanceof HTMLElement)) return;
    // A zero-height sentinel can miss the observer at the exact bottom edge.
    const onScroll = () => {
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 80) {
        loadMoreRef.current();
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [hasNextPage, items.length, paginationPaused]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  useEffect(() => {
    if (!exportNotice) return;
    const timer = window.setTimeout(() => setExportNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [exportNotice]);

  useEffect(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, [selected, searchQuery, bulkEnabled]);

  useEffect(() => {
    const visible = new Set(items.map((item) => item.id));
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (visible.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [items]);

  useEffect(() => {
    if (bulkMoveTarget !== 'unfiled' && !Object.hasOwn(folders, bulkMoveTarget)) {
      setBulkMoveTarget('unfiled');
    }
  }, [bulkMoveTarget, folders]);

  useEffect(() => {
    if (!menuId) return;
    const close = () => setMenuId(null);
    const root = menuRef.current?.getRootNode() ?? menuButtonRef.current?.getRootNode();
    const shadowRoot = root instanceof ShadowRoot ? root : null;
    const isInside = (path: EventTarget[]) =>
      path.some(
        (node) =>
          node instanceof Element &&
          (node.classList.contains('ax-conv-menu') ||
            node.classList.contains('ax-conv-row__menu-btn')),
      );
    const onShadowPointerDown = (event: Event) => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      if (!isInside(event.composedPath())) close();
    };
    const onDocumentPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const path = event.composedPath();
      if (shadowRoot && path.includes(shadowRoot.host)) return;
      if (!isInside(path)) close();
    };
    const scroller = menuButtonRef.current?.closest('.ax-conv-section');
    scroller?.addEventListener('scroll', close, { passive: true });
    window.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    shadowRoot?.addEventListener('pointerdown', onShadowPointerDown, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      scroller?.removeEventListener('scroll', close);
      window.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      shadowRoot?.removeEventListener('pointerdown', onShadowPointerDown, true);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, [menuId]);

  const closeMenu = (restoreFocus: boolean) => {
    setMenuId(null);
    if (!restoreFocus) return;
    const trigger = menuButtonRef.current;
    if (isValidReturnTarget(trigger)) {
      trigger.focus();
    }
  };

  const toggleMenu = (conversationId: string, button: HTMLButtonElement) => {
    if (menuId === conversationId) {
      closeMenu(true);
      return;
    }
    const rect = button.getBoundingClientRect();
    const margin = 8;
    const width = 240;
    const below = window.innerHeight - rect.bottom - margin * 2;
    const above = rect.top - margin * 2;
    const up = below < 300 && above > below;
    setMenuPlacement({
      top: up ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)),
      up,
      maxHeight: Math.max(200, Math.min(460, up ? above : below)),
    });
    menuButtonRef.current = button;
    // Fixed positioning inside the drawer is relative to its transform. Portal
    // to `.ax-root` inside the shadow root so viewport coordinates stay
    // viewport-based while preserving `[data-ax-theme="dark"]` token inheritance.
    const root = button.getRootNode();
    setMenuContainer(
      root instanceof ShadowRoot
        ? (root.querySelector<HTMLElement>('.ax-root') ?? root)
        : document.body,
    );
    setMenuId(conversationId);
  };

  const menuConversation = menuId ? (items.find((item) => item.id === menuId) ?? null) : null;
  const menuAssignedId = menuConversation ? (assignments[menuConversation.id] ?? null) : null;
  const menuOpen = Boolean(menuConversation && menuContainer);

  useMenuKeyboard({
    menuRef,
    open: menuOpen,
    openKey: menuConversation?.id ?? null,
    onClose: () => setMenuId(null),
    returnFocusTo: menuButtonRef,
  });

  const title =
    selected === 'all'
      ? t('sidebar.allChats')
      : selected === 'unfiled'
        ? t('sidebar.unfiled')
        : (folders[selected]?.name ?? t('sidebar.unfiled'));

  const move = async (id: string, folderId: string | null) => {
    closeMenu(true);
    await dispatchAndCommit({ kind: 'conversation/move', conversationId: id, folderId });
  };

  const copyLink = async (conversation: ConversationSummary) => {
    try {
      await navigator.clipboard.writeText(
        new URL(
          buildConversationUrlForAccount(conversation.id, conversation.account, {
            routeKind: conversation.routeKind,
            gemId: conversation.gizmoId,
          }),
          location.origin,
        ).href,
      );
      setCopiedId(conversation.id);
    } catch {
      setCopiedId(null);
    }
  };

  const exportConversation = async (id: string, format: ExportFormat) => {
    if (exportingId) return;
    setExportingId(id);
    closeMenu(true);
    setExportNotice(null);
    try {
      const result = await exportOpenConversation({ conversationId: id, format });
      if (!result.ok) {
        setExportNotice(result.message);
      }
    } catch {
      setExportNotice(t('sidebar.exportFailed'));
    } finally {
      setExportingId(null);
    }
  };

  const toggleSelectMode = () => {
    setSelecting((current) => !current);
    setSelectedIds(new Set());
  };

  const toggleSelected = (id: string, checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const bulkMove = async () => {
    const target =
      bulkMoveTarget === 'unfiled' || !Object.hasOwn(folders, bulkMoveTarget)
        ? null
        : bulkMoveTarget;
    const ids = Array.from(selectedIds);
    setSelectedIds(new Set());
    await Promise.allSettled(
      ids.map((id) =>
        dispatchAndCommit({ kind: 'conversation/move', conversationId: id, folderId: target }),
      ),
    );
  };

  const emptyText = searchQuery
    ? t('sidebar.noResults')
    : selected !== 'all' && selected !== 'unfiled'
      ? t('sidebar.noFolderConversations')
      : t('sidebar.noConversations');

  return (
    <div className="ax-conv-section">
      <div className="ax-sidebar__section-title ax-conv-section__head">
        <span>{title}</span>
        <span className="ax-inline">
          {total !== null ? <span className="ax-badge">{total}</span> : null}
          {bulkEnabled && items.length > 0 ? (
            <button
              type="button"
              className="ax-icon-btn"
              title={selecting ? t('sidebar.cancelSelect') : t('sidebar.select')}
              aria-label={selecting ? t('sidebar.cancelSelect') : t('sidebar.select')}
              onClick={toggleSelectMode}
            >
              {selecting ? <CheckSquare size={14} /> : <Square size={14} />}
            </button>
          ) : null}
          <a
            className="ax-icon-btn"
            href={buildConversationUrl()}
            title={t('sidebar.newChat')}
            aria-label={t('sidebar.newChat')}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              event.preventDefault();
              const href = buildConversationUrl();
              const persist =
                selected === 'all' || selected === 'unfiled'
                  ? clearPendingFolderForNewChat()
                  : rememberFolderForNewChat(selected, knownConversationIds, getConversationId());
              void Promise.resolve(persist).finally(() => {
                window.location.assign(href);
              });
            }}
          >
            <Plus size={14} />
          </a>
        </span>
      </div>

      {searchQuery ? (
        <div className="ax-conv-search-note">
          {t('sidebar.searchResults', { query: searchQuery })}
        </div>
      ) : null}
      {exportNotice ? <div className="ax-sidebar__notice">{exportNotice}</div> : null}

      {loading && items.length === 0 ? (
        <div className="ax-stack ax-conv-skeleton" aria-label={t('sidebar.loading')}>
          <div className="ax-skeleton-row" />
          <div className="ax-skeleton-row" />
          <div className="ax-skeleton-row" />
        </div>
      ) : null}

      {error && items.length === 0 ? (
        <div className="ax-stack">
          <div className="ax-empty">{errorMessage(error)}</div>
          <button type="button" className="ax-btn" onClick={onRetry}>
            {t('sidebar.retry')}
          </button>
        </div>
      ) : null}

      {!loading && !error && items.length === 0 ? (
        <div className="ax-empty">{emptyText}</div>
      ) : null}

      {groups.map((group) => (
        <div key={group.bucket} className="ax-conv-group">
          <div className="ax-conv-group__title" title={t('time.localActivityTooltip')}>
            {t(TIME_KEYS[group.bucket])}
          </div>
          {group.items.map((conversation) => {
            const assignedId = assignments[conversation.id] ?? null;
            const assigned = assignedId ? folders[assignedId] : null;
            const matchSource = matchSources?.get(conversation.id);
            const open = menuId === conversation.id;

            return (
              <div key={conversation.id} className="ax-conv-item">
                <div className="ax-conv-row" data-open={open}>
                  {selecting ? (
                    <label className="ax-conv-check">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(conversation.id)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => toggleSelected(conversation.id, event.target.checked)}
                        aria-label={conversation.title}
                      />
                    </label>
                  ) : null}
                  <a
                    className="ax-conv-row__link"
                    href={buildConversationUrlForAccount(conversation.id, conversation.account, {
                      routeKind: conversation.routeKind,
                      gemId: conversation.gizmoId,
                    })}
                  >
                    {assigned ? (
                      <span
                        className="ax-folder-dot ax-folder-dot--small"
                        style={{ background: folderColor(assigned.color) }}
                        title={assigned.name}
                      />
                    ) : null}
                    <span className="ax-row-label">{conversation.title}</span>
                    {matchSource && matchSource !== 'title' ? (
                      <span className="ax-match-hint">{t(MATCH_SOURCE_KEYS[matchSource])}</span>
                    ) : null}
                  </a>

                  <button
                    type="button"
                    className="ax-icon-btn ax-conv-row__menu-btn"
                    aria-label={t('sidebar.more')}
                    title={t('sidebar.more')}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    aria-controls={open ? CONV_MENU_ID : undefined}
                    onClick={(event) => toggleMenu(conversation.id, event.currentTarget)}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ))}

      {menuConversation && menuContainer
        ? createPortal(
            <div
              ref={menuRef}
              id={CONV_MENU_ID}
              className="ax-conv-menu"
              role="menu"
              aria-label={t('sidebar.more')}
              data-placement={menuPlacement.up ? 'above' : 'below'}
              style={{
                top: menuPlacement.top,
                left: menuPlacement.left,
                maxHeight: menuPlacement.maxHeight,
              }}
            >
              <div className="ax-conv-menu__label">{t('sidebar.moveTo')}</div>
              <div className="ax-conv-menu__folders">
                <button
                  type="button"
                  role="menuitem"
                  data-active={menuAssignedId === null}
                  onClick={() => void move(menuConversation.id, null)}
                >
                  {t('sidebar.moveToUnfiled')}
                </button>
                {folderOptions.map(({ folder, depth }) => (
                  <button
                    key={folder.id}
                    type="button"
                    role="menuitem"
                    data-active={menuAssignedId === folder.id}
                    style={{ paddingLeft: 8 + depth * 12 }}
                    onClick={() => void move(menuConversation.id, folder.id)}
                  >
                    <span
                      className="ax-folder-dot ax-folder-dot--small"
                      style={{ background: folderColor(folder.color) }}
                    />
                    {folder.name}
                  </button>
                ))}
              </div>

              <div className="ax-divider" />

              <button type="button" role="menuitem" onClick={() => void copyLink(menuConversation)}>
                {copiedId === menuConversation.id ? t('sidebar.copied') : t('sidebar.copyLink')}
              </button>
              {exportEnabled && menuConversation.id === currentConversationId ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={exportingId === menuConversation.id}
                    onClick={() => void exportConversation(menuConversation.id, 'md')}
                  >
                    <Download size={12} style={{ verticalAlign: 'middle' }} />
                    {exportingId === menuConversation.id
                      ? t('sidebar.exporting')
                      : t('sidebar.exportMarkdown')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={exportingId === menuConversation.id}
                    onClick={() => void exportConversation(menuConversation.id, 'html')}
                  >
                    <Download size={12} style={{ verticalAlign: 'middle' }} />
                    {exportingId === menuConversation.id
                      ? t('sidebar.exporting')
                      : t('sidebar.exportHtml')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={exportingId === menuConversation.id}
                    onClick={() => void exportConversation(menuConversation.id, 'pdf')}
                  >
                    <Printer size={12} style={{ verticalAlign: 'middle' }} />
                    {exportingId === menuConversation.id
                      ? t('sidebar.exporting')
                      : t('sidebar.exportPdf')}
                  </button>
                </>
              ) : null}
            </div>,
            menuContainer,
          )
        : null}

      {hasNextPage ? (
        <div ref={sentinelRef} className="ax-conv-sentinel">
          {isFetchingNextPage ? (
            t('sidebar.loading')
          ) : paginationPaused ? (
            <button type="button" className="ax-btn" onClick={onLoadMore}>
              {t('sidebar.retry')}
            </button>
          ) : null}
        </div>
      ) : null}

      {selecting ? (
        <div className="ax-bulk-bar">
          <div className="ax-bulk-bar__summary">
            {t('sidebar.selectedCount', { count: String(selectedIds.size) })}
            <button type="button" className="ax-link" onClick={toggleSelectMode}>
              {t('common.cancel')}
            </button>
          </div>
          <div className="ax-bulk-bar__actions">
            <select
              className="ax-select"
              style={{ maxWidth: 140 }}
              value={bulkMoveTarget}
              onChange={(event) => setBulkMoveTarget(event.target.value)}
              aria-label={t('sidebar.moveTo')}
            >
              <option value="unfiled">{t('sidebar.moveToUnfiled')}</option>
              {folderOptions.map(({ folder, depth }) => (
                <option key={folder.id} value={folder.id}>
                  {' '.repeat(Math.min(depth, 4))}
                  {folder.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ax-btn"
              disabled={selectedIds.size === 0}
              onClick={() => void bulkMove()}
            >
              {t('sidebar.bulkMove')}
            </button>
          </div>
        </div>
      ) : null}

      {error && items.length > 0 ? (
        <button type="button" className="ax-btn" onClick={onRetry}>
          {t('sidebar.retry')}
        </button>
      ) : null}
    </div>
  );
}
