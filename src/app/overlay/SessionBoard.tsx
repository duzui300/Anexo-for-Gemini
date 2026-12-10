import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import {
  Bookmark,
  CheckSquare,
  ChevronDown,
  Clock3,
  Folder,
  FolderInput,
  Inbox,
  Search,
  Square,
  Star,
  StickyNote,
  X,
} from 'lucide-react';
import { ChatGptApiError } from '@/chatgpt/client';
import { useCurrentConversationId } from '@/chatgpt/use-current-conversation';
import type { Folder as FolderRecord } from '@/data/schema';
import { mergeConversationSummaries } from '@/domain/conversation-list';
import { folderColor } from '@/domain/folder-colors';
import { countAssignedConversations, folderDescendantIds } from '@/domain/folder-tree';
import {
  countByConversationId,
  formatRelativeTimestamp,
  listFolderPaths,
} from '@/domain/session-board';
import { groupByTimeBucket } from '@/domain/time-buckets';
import {
  conversationItems,
  useConversationDelete,
  useConversationIndex,
  useConversationPatch,
  useConversationSearch,
} from '@/features/conversations/hooks';
import { useDebouncedValue } from '@/features/conversations/use-debounced-value';
import { getLocale, t } from '@/i18n';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { AnexoMark } from '@/ui/AnexoMark';
import { useDialogFocus } from '@/ui/use-dialog-focus';
import type { ConversationSummary } from '@/types/chatgpt';
import { TIME_KEYS } from '../sidebar/ConversationSection';
import { SessionMoveMenu } from './SessionMoveMenu';

type BoardScope = 'all' | 'starred' | 'unfiled' | { folderId: string };

interface MoveMenuState {
  conversationId: string;
  top: number;
  left: number;
  up: boolean;
  maxHeight: number;
}

const DRAG_MIME = 'application/x-anexo-conversation-ids';

function readDraggedIds(data: DataTransfer): string[] {
  if (!data.types.includes(DRAG_MIME)) return [];
  const serialized = data.getData(DRAG_MIME);
  if (serialized) {
    try {
      const parsed: unknown = JSON.parse(serialized);
      if (Array.isArray(parsed)) {
        return parsed.filter((value): value is string => typeof value === 'string');
      }
    } catch {
      // Fall back to the single id below.
    }
  }
  const single = data.getData('text/plain');
  return single ? [single] : [];
}

function errorMessage(error: unknown): string {
  if (error instanceof ChatGptApiError) {
    if (error.status === 401) return t('sidebar.signIn');
    if (error.status === 429) return t('sidebar.rateLimited');
  }
  return t('sidebar.loadFailed');
}

function BoardCard({
  conversation,
  folder,
  folderPath,
  noteCount,
  bookmarkCount,
  selected,
  selecting,
  selectionEnabled,
  menuOpen,
  dragging,
  onToggleSelected,
  onToggleStar,
  onOpen,
  onOpenMoveMenu,
  onDragStart,
  onDragEnd,
}: {
  conversation: ConversationSummary;
  folder: FolderRecord | null;
  folderPath: string | null;
  noteCount: number;
  bookmarkCount: number;
  selected: boolean;
  selecting: boolean;
  selectionEnabled: boolean;
  menuOpen: boolean;
  dragging: boolean;
  onToggleSelected: (checked: boolean) => void;
  onToggleStar: () => void;
  onOpen: () => void;
  onOpenMoveMenu: (anchor: HTMLElement) => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const relative = formatRelativeTimestamp(conversation.updateTime, getLocale());
  const absolute =
    conversation.updateTime === null
      ? null
      : new Intl.DateTimeFormat(getLocale(), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(conversation.updateTime);
  const chipLabel = folder ? (folderPath ?? folder.name) : t('sidebar.unfiled');
  const accent = folder ? folderColor(folder.color) : 'var(--ax-border-strong)';

  return (
    <article
      className="ax-board-card"
      data-selected={selected}
      data-selecting={selecting}
      data-dragging={dragging}
      style={{ '--ax-board-accent': accent } as CSSProperties}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('a, button, input, label, select')
        ) {
          return;
        }
        if (selecting) {
          onToggleSelected(!selected);
          return;
        }
        onOpen();
      }}
    >
      <div className="ax-board-card__top">
        {selectionEnabled ? (
          <label className="ax-board-card__check" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              checked={selected}
              aria-label={conversation.title}
              onChange={(event) => onToggleSelected(event.target.checked)}
            />
          </label>
        ) : null}
        <button
          type="button"
          className="ax-board-card__folder"
          data-board-move-trigger
          aria-expanded={menuOpen}
          aria-controls="ax-board-move-menu"
          aria-label={`${t('sidebar.moveTo')}: ${chipLabel}`}
          title={chipLabel}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMoveMenu(event.currentTarget);
          }}
        >
          <span
            className="ax-folder-dot ax-folder-dot--small"
            style={{ background: folder ? folderColor(folder.color) : 'var(--ax-border-strong)' }}
          />
          <span className="ax-board-card__folder-path">{chipLabel}</span>
          <ChevronDown className="ax-board-card__folder-chevron" size={10} />
        </button>
        <span className="ax-spacer" />
        <button
          type="button"
          className="ax-board-card__move"
          data-board-move-trigger
          aria-expanded={menuOpen}
          aria-controls="ax-board-move-menu"
          aria-label={t('sidebar.moveTo')}
          title={t('sidebar.moveTo')}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMoveMenu(event.currentTarget);
          }}
        >
          <FolderInput size={14} />
        </button>
        <button
          type="button"
          className="ax-board-card__star"
          data-starred={conversation.isStarred}
          aria-pressed={conversation.isStarred}
          aria-label={conversation.isStarred ? t('sidebar.unstar') : t('sidebar.star')}
          title={conversation.isStarred ? t('sidebar.unstar') : t('sidebar.star')}
          onClick={(event) => {
            event.stopPropagation();
            onToggleStar();
          }}
        >
          <Star size={14} fill={conversation.isStarred ? 'currentColor' : 'none'} />
        </button>
      </div>

      <a
        className="ax-board-card__title"
        href={`/c/${conversation.id}`}
        title={conversation.title}
        onClick={(event) => {
          event.preventDefault();
          if (selecting) {
            onToggleSelected(!selected);
            return;
          }
          onOpen();
        }}
      >
        {conversation.title}
      </a>

      <div className="ax-board-card__meta">
        {relative ? (
          <span title={absolute ?? undefined}>
            <Clock3 size={12} />
            {relative}
          </span>
        ) : null}
        {noteCount > 0 ? (
          <span title={t('rail.notes')}>
            <StickyNote size={12} />
            {noteCount}
          </span>
        ) : null}
        {bookmarkCount > 0 ? (
          <span title={t('rail.bookmarks')}>
            <Bookmark size={12} />
            {bookmarkCount}
          </span>
        ) : null}
      </div>
    </article>
  );
}

export function SessionBoard({ onClose }: { onClose: () => void }) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const currentConversationId = useCurrentConversationId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const moveTriggerRef = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 220);
  const [scope, setScope] = useState<BoardScope>('all');
  const [folderFilter, setFolderFilter] = useState('');
  const [notesOnly, setNotesOnly] = useState(false);
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [draggingIds, setDraggingIds] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [moveMenu, setMoveMenu] = useState<MoveMenuState | null>(null);
  const selectionActive = settings.features.bulk && selecting;

  const closeMoveMenu = (restoreFocus: boolean) => {
    setMoveMenu(null);
    if (!restoreFocus) return;
    window.requestAnimationFrame(() => {
      if (moveTriggerRef.current?.isConnected) moveTriggerRef.current.focus();
    });
  };

  useDialogFocus(dialogRef, onClose, searchRef, () => {
    if (!moveMenu) return false;
    closeMoveMenu(true);
    return true;
  });

  const index = useConversationIndex(true);
  const items = useMemo(() => conversationItems(index.data), [index.data]);
  const total = index.data?.pages[0]?.total ?? null;
  const serverSearch = useConversationSearch(debouncedQuery);
  const searchItems = useMemo(() => conversationItems(serverSearch.data), [serverSearch.data]);
  const immediateQuery = query.trim();
  const pending = immediateQuery !== debouncedQuery;
  const needle = (pending ? immediateQuery : debouncedQuery).toLowerCase();
  const localMatches = useMemo(() => {
    if (!needle) return items;
    return items.filter((conversation) => conversation.title.toLowerCase().includes(needle));
  }, [items, needle]);
  const sourceItems = useMemo(() => {
    if (!needle) return items;
    // While the debounce settles, show local title matches immediately. Once it
    // has settled, server results can match message content, so keep them
    // without title-filtering.
    if (pending) return localMatches;
    return mergeConversationSummaries(searchItems, localMatches);
  }, [items, localMatches, needle, pending, searchItems]);

  const folderRows = useMemo(() => listFolderPaths(db.folders), [db.folders]);
  const pathById = useMemo(
    () => new Map(folderRows.map((row) => [row.folder.id, row.fullPath])),
    [folderRows],
  );
  const folderCounts = useMemo(
    () => countAssignedConversations(db.folders, db.conversationFolders),
    [db.folders, db.conversationFolders],
  );
  const noteCounts = useMemo(() => countByConversationId(db.notes), [db.notes]);
  const bookmarkCounts = useMemo(() => countByConversationId(db.bookmarks), [db.bookmarks]);
  const starredCount = useMemo(
    () => items.filter((conversation) => conversation.isStarred).length,
    [items],
  );
  const unfiledCount = useMemo(
    () => items.filter((conversation) => !db.conversationFolders[conversation.id]).length,
    [items, db.conversationFolders],
  );

  const folderNeedle = folderFilter.trim().toLowerCase();
  const visibleFolders = useMemo(
    () =>
      folderNeedle
        ? folderRows.filter((row) => row.fullPath.toLowerCase().includes(folderNeedle))
        : folderRows,
    [folderRows, folderNeedle],
  );

  useEffect(() => {
    if (!settings.features.notes) setNotesOnly(false);
  }, [settings.features.notes]);

  useEffect(() => {
    if (settings.features.sidebar) return;
    onClose();
  }, [onClose, settings.features.sidebar]);

  useEffect(() => {
    if (!settings.features.bookmarks) setBookmarksOnly(false);
  }, [settings.features.bookmarks]);

  useEffect(() => {
    if (settings.features.bulk) return;
    setSelecting(false);
    setSelectedIds(new Set());
    setBulkConfirm(false);
  }, [settings.features.bulk]);

  useEffect(() => {
    if (typeof scope === 'object' && !db.folders[scope.folderId]) setScope('all');
  }, [db.folders, scope]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const selectedFolderIds = useMemo(
    () => (typeof scope === 'object' ? folderDescendantIds(db.folders, scope.folderId) : null),
    [db.folders, scope],
  );

  const filtered = useMemo(() => {
    return sourceItems.filter((conversation) => {
      const assigned = db.conversationFolders[conversation.id] ?? null;
      if (scope === 'starred' && !conversation.isStarred) return false;
      if (scope === 'unfiled' && assigned !== null) return false;
      if (typeof scope === 'object') {
        if (assigned === null || selectedFolderIds?.has(assigned) !== true) return false;
      }
      if (notesOnly && !noteCounts.has(conversation.id)) return false;
      if (bookmarksOnly && !bookmarkCounts.has(conversation.id)) return false;
      return true;
    });
  }, [
    bookmarkCounts,
    bookmarksOnly,
    db.conversationFolders,
    noteCounts,
    notesOnly,
    scope,
    selectedFolderIds,
    sourceItems,
  ]);

  const groups = useMemo(
    () => groupByTimeBucket(filtered, (conversation) => conversation.updateTime),
    [filtered],
  );

  // A scope or filter change makes a hidden selection dangerous, because the
  // bulk bar would act on chats the user can no longer see.
  useEffect(() => {
    setMoveMenu(null);
    setSelecting(false);
    setSelectedIds(new Set());
    setBulkConfirm(false);
  }, [scope, notesOnly, bookmarksOnly, immediateQuery]);

  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      const visible = new Set(filtered.map((conversation) => conversation.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [filtered]);

  const loading = pending || (debouncedQuery ? serverSearch.isPending : index.isPending);
  const error = debouncedQuery ? serverSearch.error : index.error;
  const hasNextPage = debouncedQuery ? serverSearch.hasNextPage : index.hasNextPage;
  const isFetchingNextPage = debouncedQuery
    ? serverSearch.isFetchingNextPage
    : index.isFetchingNextPage;

  const loadMore = () => {
    if (debouncedQuery) void serverSearch.fetchNextPage();
    else void index.fetchNextPage();
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { rootMargin: '240px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage]);

  const retry = () => {
    if (debouncedQuery) void serverSearch.refetch();
    else void index.refetch();
  };

  const patch = useConversationPatch();
  const deleteChat = useConversationDelete();

  const exitSelection = () => {
    setSelecting(false);
    setSelectedIds(new Set());
    setBulkConfirm(false);
  };

  const toggleSelectMode = () => {
    if (selecting) exitSelection();
    else setSelecting(true);
  };

  const toggleSelected = (id: string, checked: boolean) => {
    if (!settings.features.bulk) return;
    setBulkConfirm(false);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    if (checked) setSelecting(true);
  };

  const moveConversations = async (ids: string[], folderId: string | null) => {
    if (ids.length === 0) return;
    const results = await Promise.allSettled(
      ids.map((conversationId) =>
        dispatchAndCommit({ kind: 'conversation/move', conversationId, folderId }),
      ),
    );
    const failed = results.filter((result) => result.status === 'rejected').length;
    setNotice(
      failed > 0
        ? { text: t('board.moveFailed'), error: true }
        : { text: t('board.moved', { count: ids.length }), error: false },
    );
    exitSelection();
    setDropTarget(null);
  };

  const openMoveMenu = (conversationId: string, anchor: HTMLElement) => {
    if (moveMenu?.conversationId === conversationId) {
      setMoveMenu(null);
      return;
    }

    moveTriggerRef.current = anchor;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const width = 280;
    const below = window.innerHeight - rect.bottom - margin * 2;
    const above = rect.top - margin * 2;
    const up = below < 260 && above > below;
    setMoveMenu({
      conversationId,
      top: up ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)),
      up,
      maxHeight: Math.max(200, Math.min(420, up ? above : below)),
    });
  };

  const chooseMoveTarget = (folderId: string | null) => {
    if (!moveMenu) return;
    const conversationId = moveMenu.conversationId;
    closeMoveMenu(true);
    if ((db.conversationFolders[conversationId] ?? null) === folderId) return;
    void moveConversations([conversationId], folderId);
  };

  const bulkStar = (isStarred: boolean) => {
    if (selectedIds.size === 0) return;
    for (const id of selectedIds) patch.mutate({ id, patch: { isStarred } });
    exitSelection();
  };

  const bulkArchive = () => {
    if (selectedIds.size === 0) return;
    for (const id of selectedIds) patch.mutate({ id, patch: { isArchived: true } });
    exitSelection();
  };

  const bulkMove = async () => {
    if (selectedIds.size === 0 || !bulkMoveTarget) return;
    const target = bulkMoveTarget === 'unfiled' ? null : bulkMoveTarget;
    await moveConversations([...selectedIds], target);
    setBulkMoveTarget('');
  };

  const bulkDelete = async () => {
    if (selectedIds.size === 0 || bulkDeleting) return;
    if (!bulkConfirm) {
      setBulkConfirm(true);
      return;
    }

    setBulkDeleting(true);
    const failed: string[] = [];
    for (const id of selectedIds) {
      try {
        await deleteChat.mutateAsync(id);
      } catch {
        failed.push(id);
      }
    }
    setBulkDeleting(false);
    setBulkConfirm(false);
    if (failed.length > 0) {
      setNotice({
        text: t('sidebar.bulkDeleteFailed', { count: failed.length }),
        error: true,
      });
    }
    exitSelection();
  };

  const openConversation = (id: string) => {
    onClose();
    if (id === currentConversationId) return;
    window.location.assign(`/c/${id}`);
  };

  const startDrag = (event: DragEvent<HTMLElement>, id: string) => {
    const ids = selectedIds.has(id) ? [...selectedIds] : [id];
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(ids));
    setDraggingIds(new Set(ids));
  };

  const endDrag = () => {
    setDraggingIds(new Set());
    setDropTarget(null);
  };

  const dragOverTarget = (event: DragEvent<HTMLElement>, target: string) => {
    if (!event.dataTransfer.types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(target);
  };

  const dragLeaveTarget = (event: DragEvent<HTMLElement>, target: string) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropTarget((current) => (current === target ? null : current));
  };

  const dropOnTarget = (event: DragEvent<HTMLElement>, folderId: string | null) => {
    event.preventDefault();
    const ids = readDraggedIds(event.dataTransfer);
    setDropTarget(null);
    setDraggingIds(new Set());
    void moveConversations(ids, folderId);
  };

  const scopeTitle =
    scope === 'all'
      ? t('sidebar.allChats')
      : scope === 'starred'
        ? t('board.starred')
        : scope === 'unfiled'
          ? t('sidebar.unfiled')
          : (pathById.get(scope.folderId) ??
            db.folders[scope.folderId]?.name ??
            t('sidebar.unfiled'));

  const hasActiveFilters = immediateQuery.length > 0 || notesOnly || bookmarksOnly;
  const clearFilters = () => {
    setQuery('');
    setNotesOnly(false);
    setBookmarksOnly(false);
  };

  return (
    <div
      className="ax-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ax-board"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ax-board-title"
      >
        <header className="ax-board__header">
          <div className="ax-board__brand">
            <AnexoMark size={26} />
            <h2 id="ax-board-title" className="ax-board__title">
              {t('board.title')}
            </h2>
          </div>
          <div className="ax-board__search">
            <Search className="ax-board__search-icon" size={15} />
            <input
              ref={searchRef}
              className="ax-input ax-board__search-input"
              value={query}
              placeholder={t('board.search')}
              aria-label={t('board.search')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {serverSearch.isFetching && debouncedQuery ? (
            <span className="ax-board__search-status">{t('board.searching')}</span>
          ) : null}
          <span className="ax-spacer" />
          <button
            type="button"
            className="ax-icon-btn"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>

        <div className="ax-board__body">
          <aside className="ax-board__rail">
            <button
              type="button"
              className="ax-board-rail__row"
              data-active={scope === 'all'}
              onClick={() => setScope('all')}
            >
              <Inbox className="ax-board-rail__icon" size={15} />
              <span className="ax-board-rail__label">{t('sidebar.allChats')}</span>
              {total !== null && total > 0 ? <span className="ax-row-badge">{total}</span> : null}
            </button>

            <button
              type="button"
              className="ax-board-rail__row"
              data-active={scope === 'starred'}
              onClick={() => setScope('starred')}
            >
              <Star className="ax-board-rail__icon" size={15} />
              <span className="ax-board-rail__label">{t('board.starred')}</span>
              {starredCount > 0 ? <span className="ax-row-badge">{starredCount}</span> : null}
            </button>

            <button
              type="button"
              className="ax-board-rail__row"
              data-active={scope === 'unfiled'}
              data-drop-active={dropTarget === 'unfiled'}
              onClick={() => setScope('unfiled')}
              onDragOver={(event) => dragOverTarget(event, 'unfiled')}
              onDragLeave={(event) => dragLeaveTarget(event, 'unfiled')}
              onDrop={(event) => dropOnTarget(event, null)}
            >
              <Folder className="ax-board-rail__icon" size={15} />
              <span className="ax-board-rail__label">{t('sidebar.unfiled')}</span>
              {unfiledCount > 0 ? <span className="ax-row-badge">{unfiledCount}</span> : null}
            </button>

            <div className="ax-board-rail__label-title">{t('sidebar.folders')}</div>

            {folderRows.length > 0 ? (
              <input
                className="ax-input ax-board-rail__filter"
                value={folderFilter}
                placeholder={t('board.folderFilter')}
                aria-label={t('board.folderFilter')}
                onChange={(event) => setFolderFilter(event.target.value)}
              />
            ) : null}

            <div className="ax-board-rail__folders">
              {visibleFolders.map(({ folder, parentPath, fullPath }) => {
                const active = typeof scope === 'object' && scope.folderId === folder.id;
                const count = folderCounts[folder.id] ?? 0;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    className="ax-board-rail__row ax-board-rail__folder"
                    data-active={active}
                    data-drop-active={dropTarget === folder.id}
                    style={{ '--ax-folder-color': folderColor(folder.color) } as CSSProperties}
                    title={fullPath}
                    onClick={() => setScope({ folderId: folder.id })}
                    onDragOver={(event) => dragOverTarget(event, folder.id)}
                    onDragLeave={(event) => dragLeaveTarget(event, folder.id)}
                    onDrop={(event) => dropOnTarget(event, folder.id)}
                  >
                    <span
                      className="ax-folder-dot ax-folder-dot--small"
                      style={{ background: folderColor(folder.color) }}
                    />
                    <span className="ax-board-rail__path">
                      {parentPath ? (
                        <span className="ax-board-rail__parent">{parentPath} / </span>
                      ) : null}
                      <span className="ax-board-rail__name">{folder.name}</span>
                    </span>
                    {count > 0 ? <span className="ax-row-badge">{count}</span> : null}
                  </button>
                );
              })}

              {folderRows.length > 0 && visibleFolders.length === 0 ? (
                <div className="ax-board-rail__empty">{t('board.noFolders')}</div>
              ) : null}

              {folderRows.length === 0 ? (
                <div className="ax-board-rail__empty">
                  {t('sidebar.emptyFolders')}
                  <br />
                  {t('sidebar.emptyHint')}
                </div>
              ) : null}
            </div>
          </aside>

          <main className="ax-board__main">
            <div className="ax-board-main__toolbar">
              <div className="ax-board-main__scope">
                <h3 className="ax-board-main__title" title={scopeTitle}>
                  {scopeTitle}
                </h3>
                <span className="ax-badge">{filtered.length}</span>
              </div>
              <div className="ax-board-main__filters">
                {settings.features.notes ? (
                  <button
                    type="button"
                    className="ax-board-chip"
                    data-active={notesOnly}
                    aria-pressed={notesOnly}
                    onClick={() => setNotesOnly((value) => !value)}
                  >
                    <StickyNote size={13} />
                    {t('board.notes')}
                  </button>
                ) : null}
                {settings.features.bookmarks ? (
                  <button
                    type="button"
                    className="ax-board-chip"
                    data-active={bookmarksOnly}
                    aria-pressed={bookmarksOnly}
                    onClick={() => setBookmarksOnly((value) => !value)}
                  >
                    <Bookmark size={13} />
                    {t('board.bookmarks')}
                  </button>
                ) : null}
                {hasActiveFilters ? (
                  <button type="button" className="ax-board-clear" onClick={clearFilters}>
                    {t('board.clearFilters')}
                  </button>
                ) : null}
                {settings.features.bulk ? (
                  <button
                    type="button"
                    className="ax-icon-btn ax-board-main__select"
                    title={selecting ? t('sidebar.cancelSelect') : t('sidebar.select')}
                    aria-label={selecting ? t('sidebar.cancelSelect') : t('sidebar.select')}
                    aria-pressed={selecting}
                    onClick={toggleSelectMode}
                  >
                    {selecting ? <CheckSquare size={15} /> : <Square size={15} />}
                  </button>
                ) : null}
              </div>
            </div>

            {notice ? (
              <div className="ax-board__notice" data-error={notice.error}>
                {notice.text}
              </div>
            ) : null}

            {immediateQuery ? (
              <div className="ax-board__search-note">
                {t('sidebar.searchResults', { query: immediateQuery })}
              </div>
            ) : null}

            {loading && filtered.length === 0 ? (
              <div className="ax-board-grid" aria-label={t('sidebar.loading')}>
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <div key={index} className="ax-board-skeleton" />
                ))}
              </div>
            ) : null}

            {error && filtered.length === 0 ? (
              <div className="ax-board-state">
                <div className="ax-empty">{errorMessage(error)}</div>
                <button type="button" className="ax-btn" onClick={retry}>
                  {t('sidebar.retry')}
                </button>
              </div>
            ) : null}

            {!loading && !error && filtered.length === 0 ? (
              <div className="ax-board-empty ax-empty">
                <strong>{t('board.empty')}</strong>
                <span>{t('board.emptyHint')}</span>
              </div>
            ) : null}

            {groups.map((group) => (
              <section key={group.bucket} className="ax-board-group">
                <h3 className="ax-board-group__title">{t(TIME_KEYS[group.bucket])}</h3>
                <div className="ax-board-grid">
                  {group.items.map((conversation) => {
                    const assignedId = db.conversationFolders[conversation.id] ?? null;
                    const folder = assignedId ? (db.folders[assignedId] ?? null) : null;
                    return (
                      <BoardCard
                        key={conversation.id}
                        conversation={conversation}
                        folder={folder}
                        folderPath={folder ? (pathById.get(folder.id) ?? null) : null}
                        noteCount={
                          settings.features.notes ? (noteCounts.get(conversation.id) ?? 0) : 0
                        }
                        bookmarkCount={
                          settings.features.bookmarks
                            ? (bookmarkCounts.get(conversation.id) ?? 0)
                            : 0
                        }
                        selected={selectedIds.has(conversation.id)}
                        selecting={selectionActive}
                        selectionEnabled={settings.features.bulk}
                        menuOpen={moveMenu?.conversationId === conversation.id}
                        dragging={draggingIds.has(conversation.id)}
                        onToggleSelected={(checked) => toggleSelected(conversation.id, checked)}
                        onToggleStar={() =>
                          patch.mutate({
                            id: conversation.id,
                            patch: { isStarred: !conversation.isStarred },
                          })
                        }
                        onOpen={() => openConversation(conversation.id)}
                        onOpenMoveMenu={(anchor) => openMoveMenu(conversation.id, anchor)}
                        onDragStart={(event) => startDrag(event, conversation.id)}
                        onDragEnd={endDrag}
                      />
                    );
                  })}
                </div>
              </section>
            ))}

            {hasNextPage ? (
              <div ref={sentinelRef} className="ax-conv-sentinel">
                {isFetchingNextPage ? t('sidebar.loading') : null}
              </div>
            ) : null}

            {error && filtered.length > 0 ? (
              <button type="button" className="ax-btn" onClick={retry}>
                {t('sidebar.retry')}
              </button>
            ) : null}

            {selectionActive ? (
              <div className="ax-board-bulk">
                <div className="ax-board-bulk__summary">
                  <span>{t('sidebar.selectedCount', { count: selectedIds.size })}</span>
                  {bulkConfirm ? (
                    <span className="ax-board-bulk__confirm">
                      {t('board.confirmDelete', { count: selectedIds.size })}
                    </span>
                  ) : null}
                  <button type="button" className="ax-board-clear" onClick={exitSelection}>
                    {t('common.cancel')}
                  </button>
                </div>
                <div className="ax-board-bulk__actions">
                  <select
                    className="ax-select"
                    value={bulkMoveTarget}
                    aria-label={t('sidebar.moveTo')}
                    onChange={(event) => {
                      setBulkMoveTarget(event.target.value);
                      setBulkConfirm(false);
                    }}
                  >
                    <option value="" disabled>
                      {t('sidebar.moveTo')}
                    </option>
                    <option value="unfiled">{t('sidebar.moveToUnfiled')}</option>
                    {folderRows.map(({ folder, fullPath }) => (
                      <option key={folder.id} value={folder.id}>
                        {fullPath}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ax-btn"
                    disabled={selectedIds.size === 0 || !bulkMoveTarget}
                    onClick={() => void bulkMove()}
                  >
                    {t('sidebar.bulkMove')}
                  </button>
                  <button
                    type="button"
                    className="ax-btn"
                    disabled={selectedIds.size === 0}
                    onClick={() => bulkStar(true)}
                  >
                    {t('sidebar.bulkStar')}
                  </button>
                  <button
                    type="button"
                    className="ax-btn"
                    disabled={selectedIds.size === 0}
                    onClick={() => bulkStar(false)}
                  >
                    {t('sidebar.bulkUnstar')}
                  </button>
                  <button
                    type="button"
                    className="ax-btn"
                    disabled={selectedIds.size === 0}
                    onClick={bulkArchive}
                  >
                    {t('sidebar.bulkArchive')}
                  </button>
                  <button
                    type="button"
                    className={`ax-btn${bulkConfirm ? ' ax-btn--danger' : ''}`}
                    disabled={selectedIds.size === 0 || bulkDeleting}
                    onClick={() => void bulkDelete()}
                  >
                    {bulkDeleting
                      ? t('sidebar.bulkDeleting')
                      : bulkConfirm
                        ? t('common.confirm')
                        : t('sidebar.bulkDelete')}
                  </button>
                </div>
              </div>
            ) : null}
          </main>
        </div>

        {moveMenu ? (
          <SessionMoveMenu
            key={moveMenu.conversationId}
            top={moveMenu.top}
            left={moveMenu.left}
            up={moveMenu.up}
            maxHeight={moveMenu.maxHeight}
            folders={folderRows}
            currentFolderId={db.conversationFolders[moveMenu.conversationId] ?? null}
            onChoose={chooseMoveTarget}
            onClose={() => closeMoveMenu(false)}
          />
        ) : null}
      </div>
    </div>
  );
}
