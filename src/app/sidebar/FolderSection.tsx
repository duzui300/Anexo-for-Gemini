import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  CornerLeftUp,
  Folder as FolderIcon,
  FolderPlus,
  Inbox,
  MoreHorizontal,
  Palette,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { Folder } from '@/data/schema';
import {
  buildFolderTree,
  computeFolderMove,
  countAssignedConversations,
  flattenFolderTree,
  folderDescendantIds,
  nextFolderOrder,
  siblingOrder,
  type FolderMoveAction,
} from '@/domain/folder-tree';
import { FOLDER_COLORS, folderColor, nextFolderColor } from '@/domain/folder-colors';
import { t } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showUndoToast } from '@/stores/toast-store';
import { isValidReturnTarget } from '@/ui/use-dialog-focus';
import { useMenuKeyboard } from '@/ui/use-menu-keyboard';

const FOLDER_MENU_ID = 'ax-folder-menu';

export type FolderSelection = 'all' | 'unfiled' | string;
export interface FolderFocusRequest {
  id: string;
  seq: number;
}
type DropPosition = 'before' | 'after' | 'inside';

interface FolderSectionProps {
  selected: FolderSelection;
  onSelect: (selection: FolderSelection) => void;
  onNewFolder: (opener?: HTMLElement | null) => void;
  onNewSubfolder: (parentId: string, opener?: HTMLElement | null) => void;
  unfiledCount: number;
  allCount: number | null;
  focusRequest?: FolderFocusRequest | null;
}

function RenameInput({
  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (name: string, restoreFocus: boolean) => void;
  onCancel: (restoreFocus: boolean) => void;
}) {
  const [draft, setDraft] = useState(value);
  const finishedRef = useRef(false);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (finishedRef.current) return;
      finishedRef.current = true;
      onCommit(draft, true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (finishedRef.current) return;
      finishedRef.current = true;
      onCancel(true);
    }
  };

  return (
    <input
      className="ax-input ax-folder-rename"
      value={draft}
      autoFocus
      maxLength={120}
      aria-label={t('sidebar.rename')}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (finishedRef.current) return;
        finishedRef.current = true;
        onCommit(draft, false);
      }}
      onClick={(event) => event.stopPropagation()}
    />
  );
}

function FolderRow({
  folder,
  depth,
  hasChildren,
  collapsed,
  selected,
  isRovingTarget,
  renaming,
  menuOpen,
  count,
  showCounts,
  isDragging,
  dropPosition,
  setTreeItemRef,
  setMenuButtonRef,
  onSelect,
  onFocusTreeItem,
  onTreeItemKeyDown,
  onToggleCollapse,
  onToggleMenu,
  onCommitRename,
  onCancelRename,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  folder: Folder;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  selected: boolean;
  isRovingTarget: boolean;
  renaming: boolean;
  menuOpen: boolean;
  count: number;
  showCounts: boolean;
  isDragging: boolean;
  dropPosition: DropPosition | null;
  setTreeItemRef: (node: HTMLDivElement | null) => void;
  setMenuButtonRef: (node: HTMLButtonElement | null) => void;
  onSelect: () => void;
  onFocusTreeItem: () => void;
  onTreeItemKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onToggleCollapse: () => void;
  onToggleMenu: (button: HTMLButtonElement) => void;
  onCommitRename: (name: string, restoreFocus: boolean) => void;
  onCancelRename: (restoreFocus: boolean) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (position: DropPosition) => void;
  onDrop: (position: DropPosition) => void;
}) {
  const positionFor = (event: React.DragEvent<HTMLDivElement>): DropPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    if (ratio < 0.28) return 'before';
    if (ratio > 0.72) return 'after';
    return 'inside';
  };

  return (
    <div
      className="ax-folder-row"
      data-selected={selected}
      data-dragging={isDragging}
      data-drop-position={dropPosition ?? undefined}
      data-open={menuOpen || undefined}
      style={{ paddingLeft: 4 + depth * 14 }}
      draggable={!renaming}
      onDragStart={(event) => {
        if (renaming) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', folder.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        event.preventDefault();
        onDragOver(positionFor(event));
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(positionFor(event));
      }}
    >
      {hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          className="ax-icon-btn ax-folder-row__chevron"
          aria-label={collapsed ? t('sidebar.expand') : t('sidebar.collapse')}
          onClick={(event) => {
            event.stopPropagation();
            onToggleCollapse();
          }}
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
      ) : (
        <span className="ax-folder-row__chevron" aria-hidden="true" />
      )}

      {renaming ? (
        <div className="ax-folder-row__rename">
          <span
            className="ax-folder-dot"
            style={{ background: folderColor(folder.color) }}
            aria-hidden="true"
          />
          <RenameInput value={folder.name} onCommit={onCommitRename} onCancel={onCancelRename} />
        </div>
      ) : (
        <div
          ref={setTreeItemRef}
          className="ax-folder-row__main"
          role="treeitem"
          tabIndex={isRovingTarget ? 0 : -1}
          aria-level={depth + 1}
          aria-selected={selected}
          aria-expanded={hasChildren ? !collapsed : undefined}
          data-folder-id={folder.id}
          onClick={onSelect}
          onFocus={onFocusTreeItem}
          onKeyDown={onTreeItemKeyDown}
        >
          <span
            className="ax-folder-dot"
            style={{ background: folderColor(folder.color) }}
            aria-hidden="true"
          />
          <span className="ax-row-label" title={folder.name}>
            {folder.name}
          </span>
          {showCounts && count > 0 ? <span className="ax-row-badge">{count}</span> : null}
        </div>
      )}

      <button
        ref={setMenuButtonRef}
        type="button"
        tabIndex={isRovingTarget ? 0 : -1}
        className="ax-icon-btn ax-folder-row__menu-btn"
        aria-label={t('sidebar.folderActions', { name: folder.name })}
        title={t('sidebar.more')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? FOLDER_MENU_ID : undefined}
        onClick={(event) => {
          event.stopPropagation();
          onToggleMenu(event.currentTarget);
        }}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

export function FolderSection({
  selected,
  onSelect,
  onNewFolder,
  onNewSubfolder,
  unfiledCount,
  allCount,
  focusRequest,
}: FolderSectionProps) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const [shelfOpen, setShelfOpen] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; position: DropPosition } | null>(null);
  const [focusedFolderId, setFocusedFolderId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<FolderFocusRequest | null>(null);
  const focusSeqRef = useRef(0);

  const [menuId, setMenuId] = useState<string | null>(null);
  const [menuContainer, setMenuContainer] = useState<DocumentFragment | HTMLElement | null>(null);
  const [menuPlacement, setMenuPlacement] = useState({
    top: 0,
    left: 0,
    up: false,
    maxHeight: 340,
  });
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const treeItemRefs = useRef(new Map<string, HTMLDivElement>());
  const rowMenuButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  const requestRowFocus = (id: string) => {
    setFocusedFolderId(id);
    focusSeqRef.current += 1;
    setPendingFocus({ id, seq: focusSeqRef.current });
  };

  const endDrag = () => {
    setDragId(null);
    setOver(null);
  };

  const dropInto = async (
    dragged: string | null,
    target: Folder | null,
    position: DropPosition,
  ) => {
    if (!dragged || dragged === target?.id) return;
    try {
      const descendants = folderDescendantIds(db.folders, dragged);
      let parentId: string | null;
      let order: number;

      if (!target) {
        parentId = null;
        order = nextFolderOrder(db.folders, null);
      } else if (position === 'inside') {
        if (descendants.has(target.id)) return;
        parentId = target.id;
        order = nextFolderOrder(db.folders, target.id);
      } else {
        if (target.parentId && descendants.has(target.parentId)) return;
        parentId = target.parentId;
        const nextOrder = siblingOrder(db.folders, target.id, position);
        if (nextOrder === null) return;
        order = nextOrder;
      }

      await dispatchAndCommit({
        kind: 'folder/update',
        id: dragged,
        patch: { parentId, order },
      });
    } catch {
      // Cycle and reference errors are rejected by the command layer; leave the UI intact.
    } finally {
      endDrag();
    }
  };

  const collapsed = useMemo(
    () => new Set(settings.ui.collapsedFolderIds),
    [settings.ui.collapsedFolderIds],
  );
  const rows = useMemo(
    () => flattenFolderTree(buildFolderTree(db.folders), collapsed),
    [db.folders, collapsed],
  );
  const counts = useMemo(
    () => countAssignedConversations(db.folders, db.conversationFolders),
    [db.conversationFolders, db.folders],
  );

  const visibleRowIds = useMemo(() => new Set(rows.map((row) => row.folder.id)), [rows]);
  const activeFolderId = useMemo(() => {
    if (focusedFolderId && visibleRowIds.has(focusedFolderId)) return focusedFolderId;
    if (selected !== 'all' && selected !== 'unfiled' && visibleRowIds.has(selected)) {
      return selected;
    }
    return rows[0]?.folder.id ?? null;
  }, [focusedFolderId, rows, selected, visibleRowIds]);

  useEffect(() => {
    if (!focusRequest) return;
    setShelfOpen(true);
    setFocusedFolderId(focusRequest.id);
    setPendingFocus(focusRequest);
  }, [focusRequest]);

  useEffect(() => {
    if (!pendingFocus || !shelfOpen) return;
    if (renamingId === pendingFocus.id) return;
    const node = treeItemRefs.current.get(pendingFocus.id);
    if (node && node.isConnected) {
      node.focus();
      setPendingFocus(null);
    }
  }, [pendingFocus, renamingId, rows, shelfOpen]);

  useEffect(() => {
    if (!menuId) return;
    const close = () => setMenuId(null);
    const root = menuRef.current?.getRootNode() ?? menuButtonRef.current?.getRootNode();
    const shadowRoot = root instanceof ShadowRoot ? root : null;
    const isInside = (path: EventTarget[]) =>
      path.some(
        (node) =>
          node instanceof Element &&
          (node.classList.contains('ax-folder-menu') ||
            node.classList.contains('ax-folder-row__menu-btn')),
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
    const scroller = menuButtonRef.current?.closest('.ax-shelf__scroll');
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

  const openMenu = (folderId: string, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    const margin = 8;
    const width = 220;
    const below = window.innerHeight - rect.bottom - margin * 2;
    const above = rect.top - margin * 2;
    const up = below < 280 && above > below;
    setMenuPlacement({
      top: up ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)),
      up,
      maxHeight: Math.max(200, Math.min(420, up ? above : below)),
    });
    menuButtonRef.current = button;
    setFocusedFolderId(folderId);
    const root = button.getRootNode();
    setMenuContainer(
      root instanceof ShadowRoot
        ? (root.querySelector<HTMLElement>('.ax-root') ?? root)
        : document.body,
    );
    setMenuId(folderId);
  };

  const toggleMenu = (folderId: string, button: HTMLButtonElement) => {
    if (menuId === folderId) {
      closeMenu(true);
      return;
    }
    openMenu(folderId, button);
  };

  const menuFolder =
    menuId && Object.hasOwn(db.folders, menuId) ? (db.folders[menuId] ?? null) : null;
  const menuOpen = Boolean(menuFolder && menuContainer);

  useMenuKeyboard({
    menuRef,
    open: menuOpen,
    openKey: menuFolder?.id ?? null,
    onClose: () => setMenuId(null),
    returnFocusTo: menuButtonRef,
  });

  const toggleCollapsed = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    void updateSettings({ ui: { collapsedFolderIds: [...next] } }).catch(() => {});
  };

  const focusRowById = (id: string) => {
    setFocusedFolderId(id);
    const node = treeItemRefs.current.get(id);
    if (node && node.isConnected) {
      node.focus();
    } else {
      requestRowFocus(id);
    }
  };

  const moveFolder = async (folderId: string, action: FolderMoveAction) => {
    const currentDb = useDbStore.getState().db;
    const patch = computeFolderMove(currentDb.folders, folderId, action);
    if (!patch) return;

    if (
      patch.expandParentId &&
      currentDb.settings.ui.collapsedFolderIds.includes(patch.expandParentId)
    ) {
      const nextCollapsed = currentDb.settings.ui.collapsedFolderIds.filter(
        (id) => id !== patch.expandParentId,
      );
      await updateSettings({ ui: { collapsedFolderIds: nextCollapsed } }).catch(() => {});
    }

    try {
      await dispatchAndCommit({
        kind: 'folder/update',
        id: folderId,
        patch: { parentId: patch.parentId, order: patch.order },
      });
      requestRowFocus(folderId);
    } catch {
      // Cycle and reference errors are rejected by the command layer; leave the UI intact.
    }
  };

  const renameFolder = async (folder: Folder, name: string, restoreFocus: boolean) => {
    setRenamingId(null);
    if (restoreFocus) requestRowFocus(folder.id);
    const next = name.trim();
    if (!next || next === folder.name) return;
    await dispatchAndCommit({ kind: 'folder/update', id: folder.id, patch: { name: next } });
  };

  const cancelRename = (folderId: string, restoreFocus: boolean) => {
    setRenamingId(null);
    if (restoreFocus) requestRowFocus(folderId);
  };

  const cycleColor = (folder: Folder) => {
    void dispatchAndCommit({
      kind: 'folder/update',
      id: folder.id,
      patch: { color: nextFolderColor(folder.color ?? FOLDER_COLORS[0]) },
    }).catch(() => {});
  };

  const removeFolder = async (folder: Folder) => {
    const currentIndex = rows.findIndex((row) => row.folder.id === folder.id);
    const snapshot = useDbStore.getState().db;
    const removedIds = folderDescendantIds(snapshot.folders, folder.id);
    const fallbackRow =
      rows.slice(currentIndex + 1).find((row) => !removedIds.has(row.folder.id)) ??
      rows
        .slice(0, Math.max(0, currentIndex))
        .reverse()
        .find((row) => !removedIds.has(row.folder.id)) ??
      null;

    const depthOf = (id: string): number => {
      let depth = 0;
      let cursor = snapshot.folders[id];
      const seen = new Set<string>();
      while (cursor?.parentId && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        depth += 1;
        cursor = snapshot.folders[cursor.parentId];
      }
      return depth;
    };
    const removedFolders = [...removedIds]
      .map((id) => snapshot.folders[id])
      .filter((item): item is Folder => item !== undefined)
      .sort((a, b) => depthOf(a.id) - depthOf(b.id));
    const removedAssignments = Object.entries(snapshot.conversationFolders).filter(([, fid]) =>
      removedIds.has(fid),
    );
    const removedCollapsed = snapshot.settings.ui.collapsedFolderIds.filter((id) =>
      removedIds.has(id),
    );

    await dispatchAndCommit({ kind: 'folder/delete', id: folder.id, reassignTo: null });
    if (fallbackRow) requestRowFocus(fallbackRow.folder.id);

    showUndoToast(t('toast.folderDeleted', { name: folder.name }), async () => {
      for (const item of removedFolders) {
        const current = useDbStore.getState().db;
        const parentId = item.parentId && current.folders[item.parentId] ? item.parentId : null;
        await dispatchAndCommit({
          kind: 'folder/create',
          folder: { ...item, parentId },
        });
      }
      for (const [conversationId, folderId] of removedAssignments) {
        await dispatchAndCommit({ kind: 'conversation/move', conversationId, folderId });
      }
      if (removedCollapsed.length > 0) {
        const currentCollapsed = useDbStore.getState().db.settings.ui.collapsedFolderIds;
        const merged = [...new Set([...currentCollapsed, ...removedCollapsed])];
        await updateSettings({ ui: { collapsedFolderIds: merged } });
      }
    });
  };

  const handleTreeItemKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    index: number,
    folder: Folder,
    hasChildren: boolean,
  ) => {
    if (event.target !== event.currentTarget) return;
    if (event.nativeEvent.isComposing) return;

    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        void moveFolder(folder.id, 'moveUp');
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        void moveFolder(folder.id, 'moveDown');
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        void moveFolder(folder.id, 'nestInPrevious');
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        void moveFolder(folder.id, 'moveToParent');
        return;
      }
    }

    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const button = rowMenuButtonRefs.current.get(folder.id);
      if (button) openMenu(folder.id, button);
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey) return;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(folder.id);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = rows[index + 1];
      if (next) focusRowById(next.folder.id);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const previous = rows[index - 1];
      if (previous) focusRowById(previous.folder.id);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      const first = rows[0];
      if (first) focusRowById(first.folder.id);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      const last = rows[rows.length - 1];
      if (last) focusRowById(last.folder.id);
      return;
    }

    if (event.key === 'ArrowRight') {
      if (!hasChildren) return;
      event.preventDefault();
      if (collapsed.has(folder.id)) {
        toggleCollapsed(folder.id);
      } else {
        const firstChild = rows[index + 1];
        if (firstChild) focusRowById(firstChild.folder.id);
      }
      return;
    }

    if (event.key === 'ArrowLeft') {
      if (hasChildren && !collapsed.has(folder.id)) {
        event.preventDefault();
        toggleCollapsed(folder.id);
        return;
      }
      if (folder.parentId && visibleRowIds.has(folder.parentId)) {
        event.preventDefault();
        focusRowById(folder.parentId);
      }
    }
  };

  const canMoveUp = menuFolder
    ? computeFolderMove(db.folders, menuFolder.id, 'moveUp') !== null
    : false;
  const canMoveDown = menuFolder
    ? computeFolderMove(db.folders, menuFolder.id, 'moveDown') !== null
    : false;
  const canNest = menuFolder
    ? computeFolderMove(db.folders, menuFolder.id, 'nestInPrevious') !== null
    : false;
  const canMoveToParent = menuFolder
    ? computeFolderMove(db.folders, menuFolder.id, 'moveToParent') !== null
    : false;
  const canMoveToRoot = menuFolder
    ? computeFolderMove(db.folders, menuFolder.id, 'moveToRoot') !== null
    : false;

  return (
    <div className="ax-sidebar__section ax-shelf">
      <button
        type="button"
        className="ax-sidebar__section-title ax-shelf__toggle"
        aria-expanded={shelfOpen}
        onClick={() => setShelfOpen((value) => !value)}
      >
        <span>{t('sidebar.folders')}</span>
        <ChevronDown className="ax-shelf__chevron" size={13} />
      </button>

      <div className="ax-shelf__pinned">
        <div
          className="ax-folder-row"
          data-selected={selected === 'all'}
          onClick={() => onSelect('all')}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect('all');
            }
          }}
        >
          <span className="ax-folder-row__chevron" />
          <Inbox className="ax-row-icon" size={15} />
          <span className="ax-row-label">{t('sidebar.allChats')}</span>
          {settings.ui.sidebarShowCounts && allCount !== null ? (
            <span className="ax-row-badge">{allCount}</span>
          ) : null}
        </div>

        <div
          className="ax-folder-row"
          data-selected={selected === 'unfiled'}
          onClick={() => onSelect('unfiled')}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect('unfiled');
            }
          }}
        >
          <span className="ax-folder-row__chevron" />
          <FolderIcon className="ax-row-icon" size={15} />
          <span className="ax-row-label">{t('sidebar.unfiled')}</span>
          {settings.ui.sidebarShowCounts && unfiledCount > 0 ? (
            <span className="ax-row-badge">{unfiledCount}</span>
          ) : null}
        </div>
      </div>

      {shelfOpen ? (
        <div className="ax-shelf__scroll">
          {rows.length > 0 ? (
            <div className="ax-folder-tree" role="tree" aria-label={t('sidebar.folders')}>
              {rows.map(({ folder, depth, hasChildren }, index) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  depth={depth}
                  hasChildren={hasChildren}
                  collapsed={collapsed.has(folder.id)}
                  selected={selected === folder.id}
                  isRovingTarget={activeFolderId === folder.id}
                  renaming={renamingId === folder.id}
                  menuOpen={menuId === folder.id}
                  count={counts[folder.id] ?? 0}
                  showCounts={settings.ui.sidebarShowCounts}
                  isDragging={dragId === folder.id}
                  dropPosition={
                    over?.id === folder.id && dragId !== folder.id ? over.position : null
                  }
                  setTreeItemRef={(node) => {
                    if (node) treeItemRefs.current.set(folder.id, node);
                    else treeItemRefs.current.delete(folder.id);
                  }}
                  setMenuButtonRef={(node) => {
                    if (node) rowMenuButtonRefs.current.set(folder.id, node);
                    else rowMenuButtonRefs.current.delete(folder.id);
                  }}
                  onSelect={() => {
                    setFocusedFolderId(folder.id);
                    onSelect(folder.id);
                  }}
                  onFocusTreeItem={() => setFocusedFolderId(folder.id)}
                  onTreeItemKeyDown={(event) =>
                    handleTreeItemKeyDown(event, index, folder, hasChildren)
                  }
                  onToggleCollapse={() => toggleCollapsed(folder.id)}
                  onToggleMenu={(button) => toggleMenu(folder.id, button)}
                  onCommitRename={(name, restoreFocus) =>
                    void renameFolder(folder, name, restoreFocus)
                  }
                  onCancelRename={(restoreFocus) => cancelRename(folder.id, restoreFocus)}
                  onDragStart={() => setDragId(folder.id)}
                  onDragOver={(position) => {
                    if (!dragId || dragId === folder.id) return;
                    setOver((current) =>
                      current?.id === folder.id && current.position === position
                        ? current
                        : { id: folder.id, position },
                    );
                  }}
                  onDrop={(position) => void dropInto(dragId, folder, position)}
                  onDragEnd={endDrag}
                />
              ))}
            </div>
          ) : (
            <div className="ax-empty-state ax-empty-state--compact">
              <strong>{t('sidebar.emptyFolders')}</strong>
              <span>{t('sidebar.emptyHint')}</span>
              <button
                type="button"
                className="ax-btn ax-btn--primary"
                onClick={(event) => onNewFolder(event.currentTarget)}
              >
                <FolderPlus size={13} />
                {t('sidebar.newFolder')}
              </button>
            </div>
          )}

          {rows.length >= 2 || dragId !== null ? (
            <div
              className="ax-folder-dropzone"
              data-active={dragId !== null && over === null}
              onDragOver={(event) => {
                if (!dragId) return;
                event.preventDefault();
                setOver((current) => (current === null ? current : null));
              }}
              onDrop={(event) => {
                event.preventDefault();
                void dropInto(dragId, null, 'inside');
              }}
            >
              {dragId ? t('sidebar.dropToRoot') : t('sidebar.dropHint')}
            </div>
          ) : null}
        </div>
      ) : null}

      {menuFolder && menuContainer
        ? createPortal(
            <div
              ref={menuRef}
              id={FOLDER_MENU_ID}
              className="ax-folder-menu"
              role="menu"
              aria-label={t('sidebar.folderActions', { name: menuFolder.name })}
              data-placement={menuPlacement.up ? 'above' : 'below'}
              style={{
                top: menuPlacement.top,
                left: menuPlacement.left,
                maxHeight: menuPlacement.maxHeight,
              }}
            >
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveUp}
                onClick={() => {
                  closeMenu(false);
                  void moveFolder(menuFolder.id, 'moveUp');
                }}
              >
                <ArrowUp size={13} />
                <span>{t('sidebar.moveUp')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveDown}
                onClick={() => {
                  closeMenu(false);
                  void moveFolder(menuFolder.id, 'moveDown');
                }}
              >
                <ArrowDown size={13} />
                <span>{t('sidebar.moveDown')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canNest}
                onClick={() => {
                  closeMenu(false);
                  void moveFolder(menuFolder.id, 'nestInPrevious');
                }}
              >
                <CornerDownRight size={13} />
                <span>{t('sidebar.nestInPrevious')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveToParent}
                onClick={() => {
                  closeMenu(false);
                  void moveFolder(menuFolder.id, 'moveToParent');
                }}
              >
                <CornerLeftUp size={13} />
                <span>{t('sidebar.moveToParent')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveToRoot}
                onClick={() => {
                  closeMenu(false);
                  void moveFolder(menuFolder.id, 'moveToRoot');
                }}
              >
                <ArrowUpToLine size={13} />
                <span>{t('sidebar.moveToRoot')}</span>
              </button>

              <div className="ax-divider" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  cycleColor(menuFolder);
                  closeMenu(true);
                }}
              >
                <Palette size={13} />
                <span>{t('sidebar.changeColor')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const opener = menuButtonRef.current;
                  closeMenu(false);
                  onNewSubfolder(menuFolder.id, opener);
                }}
              >
                <FolderPlus size={13} />
                <span>{t('sidebar.addSubfolder')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeMenu(false);
                  setRenamingId(menuFolder.id);
                }}
              >
                <Pencil size={13} />
                <span>{t('sidebar.rename')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ax-conv-menu__danger"
                onClick={() => {
                  closeMenu(false);
                  void removeFolder(menuFolder).catch(() => {});
                }}
              >
                <Trash2 size={13} />
                <span>{t('sidebar.deleteFolder')}</span>
              </button>
            </div>,
            menuContainer,
          )
        : null}
    </div>
  );
}
