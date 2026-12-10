import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
  FolderPlus,
  Inbox,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { Folder } from '@/data/schema';
import {
  buildFolderTree,
  countAssignedConversations,
  flattenFolderTree,
  folderDescendantIds,
  nextFolderOrder,
  siblingOrder,
} from '@/domain/folder-tree';
import { FOLDER_COLORS, folderColor, nextFolderColor } from '@/domain/folder-colors';
import { t } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showUndoToast } from '@/stores/toast-store';

export type FolderSelection = 'all' | 'unfiled' | string;
type DropPosition = 'before' | 'after' | 'inside';

interface FolderSectionProps {
  selected: FolderSelection;
  onSelect: (selection: FolderSelection) => void;
  onNewFolder: () => void;
  onNewSubfolder: (parentId: string) => void;
  unfiledCount: number;
  allCount: number | null;
}

function RenameInput({
  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelled.current = true;
      event.currentTarget.blur();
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
        if (cancelled.current) onCancel();
        else onCommit(draft);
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
  count,
  showCounts,
  isDragging,
  dropPosition,
  onSelect,
  onToggleCollapse,
  onNewSubfolder,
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
  count: number;
  showCounts: boolean;
  isDragging: boolean;
  dropPosition: DropPosition | null;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onNewSubfolder: () => void;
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
  const [renaming, setRenaming] = useState(false);

  const rename = async (name: string) => {
    setRenaming(false);
    const next = name.trim();
    if (!next || next === folder.name) return;
    await dispatchAndCommit({ kind: 'folder/update', id: folder.id, patch: { name: next } });
  };

  const cycleColor = () => {
    void dispatchAndCommit({
      kind: 'folder/update',
      id: folder.id,
      patch: { color: nextFolderColor(folder.color ?? FOLDER_COLORS[0]) },
    }).catch(() => {});
  };

  const remove = async () => {
    const snapshot = useDbStore.getState().db;
    const removedIds = folderDescendantIds(snapshot.folders, folder.id);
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

  return (
    <>
      <div
        className="ax-folder-row"
        data-selected={selected}
        data-dragging={isDragging}
        data-drop-position={dropPosition ?? undefined}
        style={{ paddingLeft: 4 + depth * 14 }}
        draggable
        onClick={onSelect}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect();
          }
        }}
        onDragStart={(event) => {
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
          <span className="ax-folder-row__chevron" />
        )}

        <button
          type="button"
          className="ax-folder-dot"
          style={{ background: folderColor(folder.color) }}
          aria-label={t('sidebar.changeColor')}
          title={t('sidebar.changeColor')}
          onClick={(event) => {
            event.stopPropagation();
            cycleColor();
          }}
        />

        {renaming ? (
          <RenameInput
            value={folder.name}
            onCommit={(name) => void rename(name)}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <span className="ax-row-label" title={folder.name}>
            {folder.name}
          </span>
        )}

        {showCounts && count > 0 ? <span className="ax-row-badge">{count}</span> : null}

        <span className="ax-folder-row__actions">
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.addSubfolder')}
            aria-label={t('sidebar.addSubfolder')}
            onClick={(event) => {
              event.stopPropagation();
              onNewSubfolder();
            }}
          >
            <FolderPlus size={13} />
          </button>
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.rename')}
            aria-label={t('sidebar.rename')}
            onClick={(event) => {
              event.stopPropagation();
              setRenaming(true);
            }}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="ax-icon-btn"
            title={t('sidebar.deleteFolder')}
            aria-label={t('sidebar.deleteFolder')}
            onClick={(event) => {
              event.stopPropagation();
              void remove().catch(() => {});
            }}
          >
            <Trash2 size={13} />
          </button>
        </span>
      </div>
    </>
  );
}

export function FolderSection({
  selected,
  onSelect,
  onNewFolder,
  onNewSubfolder,
  unfiledCount,
  allCount,
}: FolderSectionProps) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const [shelfOpen, setShelfOpen] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; position: DropPosition } | null>(null);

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

  const toggleCollapsed = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    void updateSettings({ ui: { collapsedFolderIds: [...next] } }).catch(() => {});
  };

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
          {rows.map(({ folder, depth, hasChildren }) => (
            <FolderRow
              key={folder.id}
              folder={folder}
              depth={depth}
              hasChildren={hasChildren}
              collapsed={collapsed.has(folder.id)}
              selected={selected === folder.id}
              count={counts[folder.id] ?? 0}
              showCounts={settings.ui.sidebarShowCounts}
              isDragging={dragId === folder.id}
              dropPosition={over?.id === folder.id && dragId !== folder.id ? over.position : null}
              onSelect={() => onSelect(folder.id)}
              onToggleCollapse={() => toggleCollapsed(folder.id)}
              onNewSubfolder={() => onNewSubfolder(folder.id)}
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

          {rows.length === 0 ? (
            <div className="ax-empty-state ax-empty-state--compact">
              <strong>{t('sidebar.emptyFolders')}</strong>
              <span>{t('sidebar.emptyHint')}</span>
              <button type="button" className="ax-btn ax-btn--primary" onClick={onNewFolder}>
                <FolderPlus size={13} />
                {t('sidebar.newFolder')}
              </button>
            </div>
          ) : null}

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
    </div>
  );
}
