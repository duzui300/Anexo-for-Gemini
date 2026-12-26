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
  Sparkles,
  Square,
  StickyNote,
  X,
} from 'lucide-react';
import { GeminiApiError } from '@/gemini/conversations';
import { buildConversationUrlForAccount } from '@/gemini/navigation';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { Folder as FolderRecord } from '@/data/schema';
import { mergeConversationSummaries } from '@/domain/conversation-list';
import {
  applyLocalActivityTimestamps,
  buildConversationSearchIndex,
  searchConversationsWithIndex,
  type ConversationMatchSource,
} from '@/domain/conversation-search';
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
  isPaginationPausedStatus,
  lastConversationPageStatus,
  useConversationIndex,
  useConversationSearch,
} from '@/features/conversations/hooks';
import { useDebouncedValue } from '@/features/conversations/use-debounced-value';
import { getLocale, t } from '@/i18n';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { AnexoMark } from '@/ui/AnexoMark';
import { isValidReturnTarget, useDialogFocus } from '@/ui/use-dialog-focus';
import type { ConversationSummary } from '@/types/conversation';
import { MATCH_SOURCE_KEYS, TIME_KEYS } from '../sidebar/ConversationSection';
import { SessionCopilot } from './SessionCopilot';
import { SessionMoveMenu } from './SessionMoveMenu';

type BoardScope = 'all' | 'unfiled' | { folderId: string };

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
  if (error instanceof GeminiApiError) {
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
  matchSource,
  selected,
  selecting,
  selectionEnabled,
  menuOpen,
  dragging,
  onToggleSelected,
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
  matchSource?: ConversationMatchSource;
  selected: boolean;
  selecting: boolean;
  selectionEnabled: boolean;
  menuOpen: boolean;
  dragging: boolean;
  onToggleSelected: (checked: boolean) => void;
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
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'ax-board-move-menu' : undefined}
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
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'ax-board-move-menu' : undefined}
          aria-label={t('sidebar.moveTo')}
          title={t('sidebar.moveTo')}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMoveMenu(event.currentTarget);
          }}
        >
          <FolderInput size={14} />
        </button>
      </div>

      <a
        className="ax-board-card__title"
        href={buildConversationUrlForAccount(conversation.id, conversation.account, {
          routeKind: conversation.routeKind,
          gemId: conversation.gizmoId,
        })}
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
          <span
            title={
              absolute
                ? t('time.localActivityAt', { time: absolute })
                : t('time.localActivityTooltip')
            }
          >
            <Clock3 size={12} />
            {relative}
          </span>
        ) : null}
        {matchSource && matchSource !== 'title' ? (
          <span className="ax-match-hint">{t(MATCH_SOURCE_KEYS[matchSource])}</span>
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
  const copilotToggleRef = useRef<HTMLButtonElement>(null);

  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 220);
  const [scope, setScope] = useState<BoardScope>('all');
  const [folderFilter, setFolderFilter] = useState('');
  const [notesOnly, setNotesOnly] = useState(false);
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');
  const [draggingIds, setDraggingIds] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [moveMenu, setMoveMenu] = useState<MoveMenuState | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const selectionActive = settings.features.bulk && selecting;

  const closeMoveMenu = (restoreFocus: boolean) => {
    setMoveMenu(null);
    if (!restoreFocus) return;
    const trigger = moveTriggerRef.current;
    if (isValidReturnTarget(trigger)) {
      trigger.focus();
      return;
    }
    window.requestAnimationFrame(() => {
      if (isValidReturnTarget(moveTriggerRef.current)) moveTriggerRef.current.focus();
    });
  };

  const closeCopilot = (restoreFocus: boolean) => {
    setCopilotOpen(false);
    if (!restoreFocus) return;
    const toggle = copilotToggleRef.current;
    if (isValidReturnTarget(toggle)) {
      toggle.focus();
      return;
    }
    window.requestAnimationFrame(() => {
      if (isValidReturnTarget(copilotToggleRef.current)) copilotToggleRef.current.focus();
    });
  };

  useDialogFocus(dialogRef, onClose, searchRef, () => {
    if (moveMenu) {
      closeMoveMenu(true);
      return true;
    }
    if (copilotOpen) {
      closeCopilot(true);
      return true;
    }
    return false;
  });

  const index = useConversationIndex(true);
  const rawItems = useMemo(() => conversationItems(index.data), [index.data]);
  const searchIndex = useMemo(
    () =>
      buildConversationSearchIndex({
        folders: db.folders,
        conversationFolders: db.conversationFolders,
        notes: db.notes,
        bookmarks: db.bookmarks,
      }),
    [db.folders, db.conversationFolders, db.notes, db.bookmarks],
  );
  const items = useMemo(
    () => applyLocalActivityTimestamps(rawItems, searchIndex),
    [rawItems, searchIndex],
  );
  const total = index.data?.pages.at(-1)?.total ?? null;
  const serverSearch = useConversationSearch(debouncedQuery);
  const searchItems = useMemo(() => conversationItems(serverSearch.data), [serverSearch.data]);
  const immediateQuery = query.trim();
  const pending = immediateQuery !== debouncedQuery;
  const needle = (pending ? immediateQuery : debouncedQuery).toLowerCase();
  const searchResult = useMemo(() => {
    if (!needle) {
      return { items, matchSources: new Map<string, ConversationMatchSource>() };
    }
    const candidates = pending
      ? items
      : applyLocalActivityTimestamps(mergeConversationSummaries(searchItems, items), searchIndex);
    const hits = searchConversationsWithIndex(candidates, needle, searchIndex);
    const matchSources = new Map<string, ConversationMatchSource>();
    for (const hit of hits) {
      matchSources.set(hit.conversation.id, hit.source);
    }
    return { items: hits.map((hit) => hit.conversation), matchSources };
  }, [items, needle, pending, searchIndex, searchItems]);
  const sourceItems = searchResult.items;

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
  const paginationPaused = !debouncedQuery && index.paginationPaused;

  const loadingMoreRef = useRef(false);
  const pendingMoreRef = useRef(false);
  const mountedRef = useRef(true);
  const queryVersionRef = useRef(0);
  useEffect(() => {
    queryVersionRef.current += 1;
    pendingMoreRef.current = false;
  }, [debouncedQuery]);
  useEffect(
    () => () => {
      mountedRef.current = false;
      pendingMoreRef.current = false;
    },
    [],
  );
  const loadMore = (force = false) => {
    if (!hasNextPage) return;
    if (!force && paginationPaused) return;
    if (loadingMoreRef.current) {
      if (!paginationPaused) pendingMoreRef.current = true;
      return;
    }
    loadingMoreRef.current = true;
    const version = queryVersionRef.current;
    const request = debouncedQuery ? serverSearch.fetchNextPage() : index.fetchNextPage();
    void request
      .then((result) => {
        if (!debouncedQuery && isPaginationPausedStatus(lastConversationPageStatus(result.data))) {
          pendingMoreRef.current = false;
        }
      })
      .finally(() => {
        loadingMoreRef.current = false;
        if (pendingMoreRef.current && mountedRef.current && version === queryVersionRef.current) {
          pendingMoreRef.current = false;
          queueMicrotask(() => loadMoreRef.current());
        } else {
          pendingMoreRef.current = false;
        }
      });
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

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
    const scroller = node.closest('.ax-board__main');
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

  const retry = () => {
    if (debouncedQuery) void serverSearch.refetch();
    else void index.refetch();
  };

  const exitSelection = () => {
    setSelecting(false);
    setSelectedIds(new Set());
  };

  const toggleSelectMode = () => {
    if (selecting) exitSelection();
    else setSelecting(true);
  };

  const toggleSelected = (id: string, checked: boolean) => {
    if (!settings.features.bulk) return;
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
      closeMoveMenu(true);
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

  const bulkMove = async () => {
    if (selectedIds.size === 0 || !bulkMoveTarget) return;
    const target = bulkMoveTarget === 'unfiled' ? null : bulkMoveTarget;
    await moveConversations([...selectedIds], target);
    setBulkMoveTarget('');
  };

  const openConversation = (conversation: ConversationSummary) => {
    onClose();
    if (conversation.id === currentConversationId) return;
    window.location.assign(
      buildConversationUrlForAccount(conversation.id, conversation.account, {
        routeKind: conversation.routeKind,
        gemId: conversation.gizmoId,
      }),
    );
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
    if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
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
            ref={copilotToggleRef}
            type="button"
            className="ax-board__copilot-toggle"
            data-active={copilotOpen}
            aria-pressed={copilotOpen}
            onClick={() => setCopilotOpen((value) => !value)}
          >
            <Sparkles size={14} />
            <span>{t('board.copilot')}</span>
          </button>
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

            {!loading && !isFetchingNextPage && !error && filtered.length === 0 ? (
              <div className="ax-board-empty ax-empty">
                <strong>{t('board.empty')}</strong>
                <span>{t('board.emptyHint')}</span>
              </div>
            ) : null}

            {groups.map((group) => (
              <section key={group.bucket} className="ax-board-group">
                <h3 className="ax-board-group__title" title={t('time.localActivityTooltip')}>
                  {t(TIME_KEYS[group.bucket])}
                </h3>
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
                        matchSource={
                          needle ? searchResult.matchSources.get(conversation.id) : undefined
                        }
                        selected={selectedIds.has(conversation.id)}
                        selecting={selectionActive}
                        selectionEnabled={settings.features.bulk}
                        menuOpen={moveMenu?.conversationId === conversation.id}
                        dragging={draggingIds.has(conversation.id)}
                        onToggleSelected={(checked) => toggleSelected(conversation.id, checked)}
                        onOpen={() => openConversation(conversation)}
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
                {isFetchingNextPage ? (
                  t('sidebar.loading')
                ) : paginationPaused ? (
                  <button type="button" className="ax-btn" onClick={() => loadMore(true)}>
                    {t('sidebar.retry')}
                  </button>
                ) : null}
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
                  <button type="button" className="ax-board-clear" onClick={exitSelection}>
                    {t('common.cancel')}
                  </button>
                </div>
                <div className="ax-board-bulk__actions">
                  <select
                    className="ax-select"
                    value={bulkMoveTarget}
                    aria-label={t('sidebar.moveTo')}
                    onChange={(event) => setBulkMoveTarget(event.target.value)}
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
                </div>
              </div>
            ) : null}
          </main>

          {copilotOpen ? (
            <SessionCopilot
              conversations={items}
              noteCounts={noteCounts}
              bookmarkCounts={bookmarkCounts}
              activeConversationId={currentConversationId}
              onClose={() => closeCopilot(true)}
            />
          ) : null}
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
            returnFocusTo={moveTriggerRef}
          />
        ) : null}
      </div>
    </div>
  );
}
