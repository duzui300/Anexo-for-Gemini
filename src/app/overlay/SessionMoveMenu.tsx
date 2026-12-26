import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Check } from 'lucide-react';
import { folderColor } from '@/domain/folder-colors';
import type { FolderPathRow } from '@/domain/session-board';
import { t } from '@/i18n';
import { useMenuKeyboard } from '@/ui/use-menu-keyboard';

interface SessionMoveMenuProps {
  top: number;
  left: number;
  up: boolean;
  maxHeight: number;
  folders: FolderPathRow[];
  currentFolderId: string | null;
  onChoose: (folderId: string | null) => void;
  onClose: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
}

const MENU_CLASS = 'ax-board-move-menu';

export function SessionMoveMenu({
  top,
  left,
  up,
  maxHeight,
  folders,
  currentFolderId,
  onChoose,
  onClose,
  returnFocusTo,
}: SessionMoveMenuProps) {
  const [filter, setFilter] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const needle = filter.trim().toLowerCase();
  const visibleFolders = useMemo(
    () => (needle ? folders.filter((row) => row.fullPath.toLowerCase().includes(needle)) : folders),
    [folders, needle],
  );

  useMenuKeyboard({
    menuRef,
    open: true,
    onClose,
    initialFocusRef: filterRef,
    filterInputRef: filterRef,
    returnFocusTo,
    onFilterEnter: () => {
      if (needle) {
        const firstMatch = visibleFolders[0];
        if (firstMatch) onChoose(firstMatch.folder.id);
        return;
      }
      onChoose(null);
    },
  });

  useEffect(() => {
    const close = () => closeRef.current();
    const root = menuRef.current?.getRootNode();
    const shadowRoot = root instanceof ShadowRoot ? root : null;
    const isInside = (path: EventTarget[]) =>
      path.some(
        (node) =>
          node instanceof Element &&
          (node.classList.contains(MENU_CLASS) || node.hasAttribute('data-board-move-trigger')),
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
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(`.${MENU_CLASS}`)) return;
      close();
    };
    const onResize = () => close();

    shadowRoot?.addEventListener('pointerdown', onShadowPointerDown, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    shadowRoot?.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      shadowRoot?.removeEventListener('pointerdown', onShadowPointerDown, true);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      shadowRoot?.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <div
      ref={menuRef}
      id="ax-board-move-menu"
      className={MENU_CLASS}
      data-placement={up ? 'above' : 'below'}
      style={{ top, left, maxHeight } as CSSProperties}
      role="menu"
      aria-label={t('sidebar.moveTo')}
    >
      <div className="ax-board-move-menu__title">{t('sidebar.moveTo')}</div>
      {folders.length > 0 ? (
        <input
          ref={filterRef}
          className="ax-input ax-board-move-menu__filter"
          value={filter}
          placeholder={t('board.folderFilter')}
          aria-label={t('board.folderFilter')}
          onChange={(event) => setFilter(event.target.value)}
        />
      ) : null}
      <div className="ax-board-move-menu__list">
        <button
          type="button"
          role="menuitem"
          className="ax-board-move-menu__item"
          data-active={currentFolderId === null}
          aria-current={currentFolderId === null ? 'true' : undefined}
          onClick={() => onChoose(null)}
        >
          <span
            className="ax-folder-dot ax-folder-dot--small"
            style={{ background: 'var(--ax-border-strong)' }}
          />
          <span className="ax-board-move-menu__path">{t('sidebar.moveToUnfiled')}</span>
          {currentFolderId === null ? (
            <Check className="ax-board-move-menu__check" size={14} aria-hidden="true" />
          ) : null}
        </button>

        {visibleFolders.map(({ folder, fullPath }) => {
          const active = currentFolderId === folder.id;
          return (
            <button
              key={folder.id}
              type="button"
              role="menuitem"
              className="ax-board-move-menu__item"
              data-active={active}
              aria-current={active ? 'true' : undefined}
              title={fullPath}
              onClick={() => onChoose(folder.id)}
            >
              <span
                className="ax-folder-dot ax-folder-dot--small"
                style={{ background: folderColor(folder.color) }}
              />
              <span className="ax-board-move-menu__path">{fullPath}</span>
              {active ? (
                <Check className="ax-board-move-menu__check" size={14} aria-hidden="true" />
              ) : null}
            </button>
          );
        })}

        {needle && visibleFolders.length === 0 ? (
          <div className="ax-board-move-menu__empty">{t('board.noFolders')}</div>
        ) : null}
      </div>
    </div>
  );
}
