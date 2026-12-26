import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SessionMoveMenu } from '@/app/overlay/SessionMoveMenu';
import type { Folder } from '@/data/schema';
import type { FolderPathRow } from '@/domain/session-board';
import { t } from '@/i18n';
import { dispatchTrustedKeyDown } from './helpers';

const WORK_FOLDER: Folder = {
  id: 'f-work',
  name: 'Work',
  color: 'blue',
  parentId: null,
  order: 0,
  createdAt: 1,
  updatedAt: 1,
};

const PROJECTS_FOLDER: Folder = {
  id: 'f-projects',
  name: 'Projects',
  color: 'purple',
  parentId: 'f-work',
  order: 1,
  createdAt: 2,
  updatedAt: 2,
};

const PERSONAL_FOLDER: Folder = {
  id: 'f-personal',
  name: 'Personal',
  color: 'green',
  parentId: null,
  order: 2,
  createdAt: 3,
  updatedAt: 3,
};

const FOLDER_ROWS: FolderPathRow[] = [
  { folder: WORK_FOLDER, depth: 0, parentPath: '', fullPath: 'Work' },
  { folder: PROJECTS_FOLDER, depth: 1, parentPath: 'Work', fullPath: 'Work / Projects' },
  { folder: PERSONAL_FOLDER, depth: 0, parentPath: '', fullPath: 'Personal' },
];

const hostsToClean: HTMLElement[] = [];

function dispatchPointerDown(
  target: EventTarget,
  options: { button?: number; path?: EventTarget[] } = {},
) {
  const event = new MouseEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: options.button ?? 0,
  });
  if (options.path) {
    Object.defineProperty(event, 'composedPath', {
      value: () => options.path,
      configurable: true,
    });
  }
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

afterEach(() => {
  for (const host of hostsToClean.splice(0)) {
    host.remove();
  }
  vi.restoreAllMocks();
});

describe('SessionMoveMenu', () => {
  it('auto-focuses the filter input, filters by fullPath, and renders the empty-filter state', () => {
    render(
      <SessionMoveMenu
        top={48}
        left={120}
        up={true}
        maxHeight={300}
        folders={FOLDER_ROWS}
        currentFolderId="f-projects"
        onChoose={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const menu = screen.getByRole('menu', { name: t('sidebar.moveTo') });
    expect(menu).toHaveAttribute('data-placement', 'above');
    expect(menu).toHaveStyle({ top: '48px', left: '120px', maxHeight: '300px' });

    const filterInput = screen.getByLabelText(t('board.folderFilter'));
    expect(document.activeElement).toBe(filterInput);

    const activeItem = screen.getByRole('menuitem', { name: 'Work / Projects' });
    expect(activeItem).toHaveAttribute('data-active', 'true');
    expect(activeItem).toHaveAttribute('aria-current', 'true');
    expect(activeItem.querySelector('.ax-board-move-menu__check')).not.toBeNull();

    fireEvent.change(filterInput, { target: { value: 'work / proj' } });
    expect(screen.getByRole('menuitem', { name: 'Work / Projects' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Work' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Personal' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') })).toBeInTheDocument();
    expect(screen.queryByText(t('board.noFolders'))).not.toBeInTheDocument();

    fireEvent.change(filterInput, { target: { value: 'no-such-folder' } });
    expect(screen.getByText(t('board.noFolders'))).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Work / Projects' })).not.toBeInTheDocument();
  });

  it('invokes onChoose with null for unfiled and folder.id for a folder row', () => {
    const onChoose = vi.fn();

    render(
      <SessionMoveMenu
        top={20}
        left={40}
        up={false}
        maxHeight={260}
        folders={FOLDER_ROWS}
        currentFolderId={null}
        onChoose={onChoose}
        onClose={vi.fn()}
      />,
    );

    const menu = screen.getByRole('menu', { name: t('sidebar.moveTo') });
    expect(menu).toHaveAttribute('data-placement', 'below');

    const unfiledItem = screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') });
    expect(unfiledItem).toHaveAttribute('data-active', 'true');
    expect(unfiledItem).toHaveAttribute('aria-current', 'true');

    fireEvent.click(unfiledItem);
    expect(onChoose).toHaveBeenCalledWith(null);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Work / Projects' }));
    expect(onChoose).toHaveBeenCalledWith('f-projects');
  });

  it('supports Wave 2B keyboard navigation, filter Enter behavior, and return focus', () => {
    const onChoose = vi.fn();
    const onClose = vi.fn();

    function Harness() {
      const triggerRef = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button ref={triggerRef} type="button">
            Open move menu
          </button>
          {open ? (
            <SessionMoveMenu
              top={16}
              left={16}
              up={false}
              maxHeight={280}
              folders={FOLDER_ROWS}
              currentFolderId={null}
              onChoose={onChoose}
              onClose={() => {
                setOpen(false);
                onClose();
              }}
              returnFocusTo={triggerRef}
            />
          ) : null}
        </>
      );
    }

    render(<Harness />);

    const filterInput = screen.getByLabelText(t('board.folderFilter'));

    expect(document.activeElement).toBe(filterInput);

    // Empty filter + Enter chooses Unfiled (null).
    dispatchTrustedKeyDown(filterInput, { key: 'Enter' });
    expect(onChoose).toHaveBeenCalledWith(null);

    // Filtered + Enter chooses the first matching folder.
    onChoose.mockClear();
    fireEvent.change(filterInput, { target: { value: 'pers' } });
    dispatchTrustedKeyDown(filterInput, { key: 'Enter' });
    expect(onChoose).toHaveBeenCalledWith('f-personal');

    // Unmatched filter + Enter does not invoke onChoose.
    onChoose.mockClear();
    fireEvent.change(filterInput, { target: { value: 'missing' } });
    dispatchTrustedKeyDown(filterInput, { key: 'Enter' });
    expect(onChoose).not.toHaveBeenCalled();

    // Clear filter and verify ArrowDown, End, Home, ArrowUp navigation.
    fireEvent.change(filterInput, { target: { value: '' } });
    const unfiledAfter = screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') });
    const workAfter = screen.getByRole('menuitem', { name: 'Work' });
    const personalAfter = screen.getByRole('menuitem', { name: 'Personal' });

    dispatchTrustedKeyDown(filterInput, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(unfiledAfter);
    dispatchTrustedKeyDown(unfiledAfter, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(workAfter);
    dispatchTrustedKeyDown(workAfter, { key: 'End' });
    expect(document.activeElement).toBe(personalAfter);
    dispatchTrustedKeyDown(personalAfter, { key: 'Home' });
    expect(document.activeElement).toBe(unfiledAfter);

    // Escape closes the menu and restores focus to the trigger.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open move menu' }));
  });

  it('focuses Unfiled when there are no folders and closes on Tab restoring trigger focus', () => {
    const onClose = vi.fn();

    function EmptyHarness() {
      const triggerRef = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button ref={triggerRef} type="button">
            Move trigger
          </button>
          {open ? (
            <SessionMoveMenu
              top={10}
              left={10}
              up={false}
              maxHeight={240}
              folders={[]}
              currentFolderId={null}
              onChoose={vi.fn()}
              onClose={() => {
                setOpen(false);
                onClose();
              }}
              returnFocusTo={triggerRef}
            />
          ) : null}
        </>
      );
    }

    render(<EmptyHarness />);

    expect(screen.queryByLabelText(t('board.folderFilter'))).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') }),
    );

    const tabEvent = dispatchTrustedKeyDown(window, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move trigger' }));
  });

  it('dismisses on outside pointerdown via composedPath while keeping clicks inside menu, on trigger, or with non-zero button open', () => {
    const onClose = vi.fn();

    render(
      <div>
        <button type="button" data-board-move-trigger>
          Card trigger
        </button>
        <div data-testid="outside">Outside area</div>
        <SessionMoveMenu
          top={10}
          left={10}
          up={false}
          maxHeight={240}
          folders={FOLDER_ROWS}
          currentFolderId={null}
          onChoose={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );

    const menu = screen.getByRole('menu');
    const menuItem = screen.getByRole('menuitem', { name: 'Work' });
    const trigger = screen.getByRole('button', { name: 'Card trigger' });
    const outside = screen.getByTestId('outside');

    // Non-primary button (right click) is ignored even outside the menu.
    dispatchPointerDown(outside, { button: 2, path: [outside, document.body, document, window] });
    expect(onClose).not.toHaveBeenCalled();

    // Click inside .ax-board-move-menu stays open.
    dispatchPointerDown(menuItem, {
      button: 0,
      path: [menuItem, menu, document.body, document, window],
    });
    expect(onClose).not.toHaveBeenCalled();

    // Click on [data-board-move-trigger] stays open.
    dispatchPointerDown(trigger, {
      button: 0,
      path: [trigger, document.body, document, window],
    });
    expect(onClose).not.toHaveBeenCalled();

    // Primary pointerdown outside dismisses the menu.
    dispatchPointerDown(outside, {
      button: 0,
      path: [outside, document.body, document, window],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dismisses on document scroll, ShadowRoot scroll, and window resize, ignores inner menu scroll, and cleans up listeners', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    hostsToClean.push(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowMount = document.createElement('div');
    const shadowScroller = document.createElement('div');
    shadow.appendChild(shadowScroller);
    shadow.appendChild(shadowMount);

    function ShadowHarness() {
      return createPortal(
        <SessionMoveMenu
          top={10}
          left={10}
          up={false}
          maxHeight={240}
          folders={FOLDER_ROWS}
          currentFolderId={null}
          onChoose={vi.fn()}
          onClose={onClose}
        />,
        shadowMount,
      );
    }

    const { unmount } = render(<ShadowHarness />);

    const menuList = shadow.querySelector<HTMLElement>('.ax-board-move-menu__list')!;
    expect(menuList).not.toBeNull();

    // Scrolling inside .ax-board-move-menu should not dismiss.
    act(() => {
      menuList.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Scrolling inside the ShadowRoot outside the menu dismisses.
    act(() => {
      shadowScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Scrolling on document dismisses.
    act(() => {
      document.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Window resize dismisses.
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(onClose).toHaveBeenCalledTimes(3);

    // Unmount cleans up document, ShadowRoot, and window listeners.
    unmount();
    onClose.mockClear();

    dispatchPointerDown(document.body, { button: 0, path: [document.body, document, window] });
    act(() => {
      shadowScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      document.dispatchEvent(new Event('scroll', { bubbles: false }));
      window.dispatchEvent(new Event('resize'));
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
