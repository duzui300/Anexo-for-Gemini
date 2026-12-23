import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { FolderSection } from '@/app/sidebar/FolderSection';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import type { Folder } from '@/data/schema';
import { nextFolderColor } from '@/domain/folder-colors';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';

const mocks = vi.hoisted(() => ({
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const current = useDbStore.getState().db;
    useDbStore.setState({ db: applyCommand(current, command) });
  }),
  updateSettings: vi.fn(async (patch: { ui?: { collapsedFolderIds?: string[] } }) => {
    const current = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...current,
        settings: {
          ...current.settings,
          ui: { ...current.settings.ui, ...(patch.ui ?? {}) },
        },
      },
    });
  }),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

function makeFolder(id: string, name: string, patch: Partial<Folder> = {}): Folder {
  return {
    id,
    name,
    color: '#1a73e8',
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function makeRect(patch: Partial<DOMRect>): DOMRect {
  return {
    x: patch.left ?? 0,
    y: patch.top ?? 0,
    top: patch.top ?? 0,
    right: patch.right ?? 0,
    bottom: patch.bottom ?? 0,
    left: patch.left ?? 0,
    width: patch.width ?? 0,
    height: patch.height ?? 0,
    toJSON: () => ({}),
  };
}

function fireDrag(element: Element, type: 'dragover' | 'drop', clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
  fireEvent(element, event);
}

function makeDataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: '',
    setData: (type: string, val: string) => store.set(type, val),
    getData: (type: string) => store.get(type) ?? '',
  };
}

function seedFolders(
  folders: Record<string, Folder>,
  options: {
    assignments?: Record<string, string>;
    collapsedFolderIds?: string[];
    sidebarShowCounts?: boolean;
  } = {},
) {
  const db = createDefaultDb(1000);
  db.folders = folders;
  db.conversationFolders = options.assignments ?? {};
  db.settings.ui.collapsedFolderIds = options.collapsedFolderIds ?? [];
  db.settings.ui.sidebarShowCounts = options.sidebarShowCounts ?? true;
  useDbStore.setState({ db, hydrated: true, error: null });
}

const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;

beforeEach(() => {
  mocks.dispatchAndCommit.mockClear();
  mocks.updateSettings.mockClear();
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  seedFolders(
    {
      f1: makeFolder('f1', 'Work', { order: 100, color: '#1a73e8' }),
      f1a: makeFolder('f1a', 'Frontend', { parentId: 'f1', order: 100, color: '#d93025' }),
      f2: makeFolder('f2', 'Personal', { order: 200, color: '#188038' }),
    },
    {
      assignments: { c1: 'f1', c2: 'f1a', c3: 'f2' },
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  useToastStore.setState({ toast: null, undoStack: [] });
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true });
});

describe('FolderSection', () => {
  it('renders All Chats, Unfiled, nested folder rows, counts, shelf toggle, empty state, and Enter/Space selection', () => {
    const onSelect = vi.fn();
    const onNewFolder = vi.fn();
    const onNewSubfolder = vi.fn();

    render(
      <FolderSection
        selected="all"
        onSelect={onSelect}
        onNewFolder={onNewFolder}
        onNewSubfolder={onNewSubfolder}
        unfiledCount={4}
        allCount={7}
      />,
    );

    const allRow = screen.getByRole('button', { name: new RegExp(t('sidebar.allChats')) });
    const unfiledRow = screen.getByRole('button', { name: new RegExp(t('sidebar.unfiled')) });
    expect(within(allRow).getByText('7')).toBeInTheDocument();
    expect(within(unfiledRow).getByText('4')).toBeInTheDocument();

    // Enter & Space selection on All Chats, Unfiled, and treeitem
    fireEvent.keyDown(allRow, { key: 'Enter' });
    fireEvent.keyDown(unfiledRow, { key: ' ' });
    const workItem = screen.getByRole('treeitem', { name: /Work/ });
    const childItem = screen.getByRole('treeitem', { name: /Frontend/ });
    expect(workItem).toHaveAttribute('aria-level', '1');
    expect(childItem).toHaveAttribute('aria-level', '2');
    expect(within(workItem).getByText('2')).toBeInTheDocument();
    fireEvent.keyDown(workItem, { key: 'Enter' });
    fireEvent.keyDown(childItem, { key: ' ' });

    expect(onSelect).toHaveBeenNthCalledWith(1, 'all');
    expect(onSelect).toHaveBeenNthCalledWith(2, 'unfiled');
    expect(onSelect).toHaveBeenNthCalledWith(3, 'f1');
    expect(onSelect).toHaveBeenNthCalledWith(4, 'f1a');

    // Shelf collapse toggle hides the folder tree
    const shelfToggle = screen.getByRole('button', { name: t('sidebar.folders') });
    expect(shelfToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(shelfToggle);
    expect(shelfToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tree')).not.toBeInTheDocument();
    fireEvent.click(shelfToggle);
    expect(screen.getByRole('tree')).toBeInTheDocument();

    // Empty state button calls onNewFolder
    act(() => {
      seedFolders({});
    });
    expect(screen.getByText(t('sidebar.emptyFolders'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.newFolder') }));
    expect(onNewFolder).toHaveBeenCalledTimes(1);
  });

  it('persists chevron collapse state, renames on Enter/blur/Escape, cycles color, and supports keyboard move menu', async () => {
    const onNewSubfolder = vi.fn();
    render(
      <FolderSection
        selected="all"
        onSelect={vi.fn()}
        onNewFolder={vi.fn()}
        onNewSubfolder={onNewSubfolder}
        unfiledCount={0}
        allCount={3}
      />,
    );

    // Chevron collapse persists collapsedFolderIds
    const collapseBtn = screen.getByRole('button', { name: t('sidebar.collapse') });
    fireEvent.click(collapseBtn);
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { collapsedFolderIds: ['f1'] } });
    expect(screen.queryByRole('treeitem', { name: /Frontend/ })).not.toBeInTheDocument();

    // Expand again via chevron
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.expand') }));
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { collapsedFolderIds: [] } });
    expect(screen.getByRole('treeitem', { name: /Frontend/ })).toBeInTheDocument();

    // Open folder actions menu on 'Work' (f1): moveUp/nest/moveToParent/moveToRoot disabled, moveDown enabled
    const workMenuBtn = screen.getByRole('button', {
      name: t('sidebar.folderActions', { name: 'Work' }),
    });
    fireEvent.click(workMenuBtn);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: t('sidebar.moveUp') })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: t('sidebar.moveDown') })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: t('sidebar.nestInPrevious') })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: t('sidebar.moveToParent') })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: t('sidebar.moveToRoot') })).toBeDisabled();

    // Cycle color via menuitem
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.changeColor') }));
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'folder/update',
      id: 'f1',
      patch: { color: nextFolderColor('#1a73e8') },
    });

    // Add subfolder via menuitem
    fireEvent.click(workMenuBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.addSubfolder') }));
    expect(onNewSubfolder).toHaveBeenCalledWith('f1', workMenuBtn);

    // Rename: open via menu, cancel on Escape -> no dispatch
    mocks.dispatchAndCommit.mockClear();
    fireEvent.click(workMenuBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.rename') }));
    const renameInput = screen.getByLabelText(t('sidebar.rename'));
    fireEvent.change(renameInput, { target: { value: 'Cancelled Name' } });
    fireEvent.keyDown(renameInput, { key: 'Escape' });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Rename: commit on Enter
    fireEvent.click(workMenuBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.rename') }));
    const renameEnter = screen.getByLabelText(t('sidebar.rename'));
    fireEvent.change(renameEnter, { target: { value: '  Engineering  ' } });
    fireEvent.keyDown(renameEnter, { key: 'Enter' });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'folder/update',
      id: 'f1',
      patch: { name: 'Engineering' },
    });

    // Rename: commit on blur
    mocks.dispatchAndCommit.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: t('sidebar.folderActions', { name: 'Personal' }) }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.rename') }));
    const renameBlur = screen.getByLabelText(t('sidebar.rename'));
    fireEvent.change(renameBlur, { target: { value: 'Life' } });
    fireEvent.blur(renameBlur);
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'folder/update',
      id: 'f2',
      patch: { name: 'Life' },
    });
  });

  it('portals folder menu into ShadowRoot .ax-root, flips above near bottom edge, and closes on outside click or move', async () => {
    const shadowHost = document.createElement('div');
    document.body.appendChild(shadowHost);
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    const axRoot = document.createElement('div');
    axRoot.className = 'ax-root';
    const mount = document.createElement('div');
    axRoot.appendChild(mount);
    shadow.appendChild(axRoot);

    render(
      <FolderSection
        selected="all"
        onSelect={vi.fn()}
        onNewFolder={vi.fn()}
        onNewSubfolder={vi.fn()}
        unfiledCount={0}
        allCount={3}
      />,
      { container: mount },
    );

    const childMenuBtn = axRoot.querySelector(
      `button[aria-label="${t('sidebar.folderActions', { name: 'Frontend' })}"]`,
    ) as HTMLButtonElement;
    // Near bottom of 800px viewport so below < 280 and above > below -> flips above
    childMenuBtn.getBoundingClientRect = () =>
      makeRect({ top: 720, bottom: 750, left: 260, right: 290, width: 30, height: 30 });

    fireEvent.click(childMenuBtn);

    const menu = axRoot.querySelector('.ax-folder-menu') as HTMLElement;
    expect(menu).toBeInTheDocument();
    expect(menu.parentElement).toBe(axRoot);
    expect(menu).toHaveAttribute('data-placement', 'above');

    // Move child to root via keyboard move menu
    const moveToRootItem = within(menu).getByRole('menuitem', { name: t('sidebar.moveToRoot') });
    expect(moveToRootItem).toBeEnabled();
    await act(async () => {
      fireEvent.click(moveToRootItem);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/update',
        id: 'f1a',
        patch: expect.objectContaining({ parentId: null }),
      }),
    );

    // Reopen and close via outside pointerdown
    fireEvent.click(childMenuBtn);
    expect(axRoot.querySelector('.ax-folder-menu')).toBeInTheDocument();
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(axRoot.querySelector('.ax-folder-menu')).not.toBeInTheDocument();
  });

  it('deletes folder tree, queues undo toast, and restores folders in depth order with assignments and collapsed IDs', async () => {
    seedFolders(
      {
        f1: makeFolder('f1', 'Work', { order: 100 }),
        f1a: makeFolder('f1a', 'Frontend', { parentId: 'f1', order: 100 }),
        f1a1: makeFolder('f1a1', 'Components', { parentId: 'f1a', order: 100 }),
        f2: makeFolder('f2', 'Personal', { order: 200 }),
      },
      {
        assignments: { c1: 'f1', c2: 'f1a', c3: 'f1a1', c4: 'f2' },
        collapsedFolderIds: ['f1a', 'f2'],
      },
    );

    render(
      <FolderSection
        selected="all"
        onSelect={vi.fn()}
        onNewFolder={vi.fn()}
        onNewSubfolder={vi.fn()}
        unfiledCount={0}
        allCount={4}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: t('sidebar.folderActions', { name: 'Work' }) }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.deleteFolder') }));
      await Promise.resolve();
    });

    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'folder/delete',
      id: 'f1',
      reassignTo: null,
    });
    expect(useDbStore.getState().db.folders.f1).toBeUndefined();
    expect(useDbStore.getState().db.folders.f1a).toBeUndefined();
    expect(useDbStore.getState().db.folders.f1a1).toBeUndefined();

    const toast = useToastStore.getState().toast;
    expect(toast?.message).toBe(t('toast.folderDeleted', { name: 'Work' }));
    expect(toast?.onAction).toBeDefined();

    mocks.dispatchAndCommit.mockClear();
    mocks.updateSettings.mockClear();

    await act(async () => {
      await toast!.onAction!();
    });

    // Folders restored in depth order: f1 -> f1a -> f1a1
    const createCalls = mocks.dispatchAndCommit.mock.calls
      .map((call) => call[0])
      .filter(
        (cmd): cmd is Extract<DbCommand, { kind: 'folder/create' }> => cmd.kind === 'folder/create',
      );
    expect(createCalls.map((c) => c.folder.id)).toEqual(['f1', 'f1a', 'f1a1']);

    // Assignments restored for all removed descendants
    const moveCalls = mocks.dispatchAndCommit.mock.calls
      .map((call) => call[0])
      .filter(
        (cmd): cmd is Extract<DbCommand, { kind: 'conversation/move' }> =>
          cmd.kind === 'conversation/move',
      );
    expect(moveCalls).toEqual(
      expect.arrayContaining([
        { kind: 'conversation/move', conversationId: 'c1', folderId: 'f1' },
        { kind: 'conversation/move', conversationId: 'c2', folderId: 'f1a' },
        { kind: 'conversation/move', conversationId: 'c3', folderId: 'f1a1' },
      ]),
    );

    // Collapsed IDs restored and merged with existing collapsed IDs
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { collapsedFolderIds: expect.arrayContaining(['f1a', 'f2']) },
    });
  });

  it('handles drag-and-drop before/inside/after zones, blocks descendant cycles, and unnests on root dropzone', async () => {
    render(
      <FolderSection
        selected="all"
        onSelect={vi.fn()}
        onNewFolder={vi.fn()}
        onNewSubfolder={vi.fn()}
        unfiledCount={0}
        allCount={3}
      />,
    );

    const workRow = screen
      .getByRole('treeitem', { name: /Work/ })
      .closest('.ax-folder-row') as HTMLElement;
    const childRow = screen
      .getByRole('treeitem', { name: /Frontend/ })
      .closest('.ax-folder-row') as HTMLElement;
    const personalRow = screen
      .getByRole('treeitem', { name: /Personal/ })
      .closest('.ax-folder-row') as HTMLElement;

    const rowRect = makeRect({
      top: 100,
      bottom: 200,
      left: 0,
      right: 200,
      width: 200,
      height: 100,
    });
    workRow.getBoundingClientRect = () => rowRect;
    childRow.getBoundingClientRect = () => rowRect;
    personalRow.getBoundingClientRect = () => rowRect;

    // 1) Drag 'Personal' (f2) BEFORE 'Work' (f1): ratio = 0.1 < 0.28 -> before
    fireEvent.dragStart(personalRow, { dataTransfer: makeDataTransfer() });
    fireDrag(workRow, 'dragover', 110);
    expect(workRow).toHaveAttribute('data-drop-position', 'before');
    await act(async () => {
      fireDrag(workRow, 'drop', 110);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/update',
        id: 'f2',
        patch: expect.objectContaining({ parentId: null }),
      }),
    );

    // 2) Drag 'Personal' (f2) INSIDE 'Work' (f1): ratio = 0.5 -> inside
    mocks.dispatchAndCommit.mockClear();
    fireEvent.dragStart(personalRow, { dataTransfer: makeDataTransfer() });
    fireDrag(workRow, 'dragover', 150);
    expect(workRow).toHaveAttribute('data-drop-position', 'inside');
    await act(async () => {
      fireDrag(workRow, 'drop', 150);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/update',
        id: 'f2',
        patch: expect.objectContaining({ parentId: 'f1' }),
      }),
    );

    // 3) Drag 'Work' (f1) INSIDE its own descendant 'Frontend' (f1a) -> blocked (no dispatch)
    mocks.dispatchAndCommit.mockClear();
    fireEvent.dragStart(workRow, { dataTransfer: makeDataTransfer() });
    fireDrag(childRow, 'dragover', 150);
    await act(async () => {
      fireDrag(childRow, 'drop', 150);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // 4) Drag 'Frontend' (f1a) AFTER 'Personal' (f2) -> after
    mocks.dispatchAndCommit.mockClear();
    fireEvent.dragStart(childRow, { dataTransfer: makeDataTransfer() });
    fireDrag(personalRow, 'dragover', 190);
    expect(personalRow).toHaveAttribute('data-drop-position', 'after');
    await act(async () => {
      fireDrag(personalRow, 'drop', 190);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/update',
        id: 'f1a',
        patch: expect.objectContaining({ parentId: 'f1' }),
      }),
    );

    // 5) Drag 'Frontend' (f1a) onto .ax-folder-dropzone -> unnests to root (parentId: null)
    mocks.dispatchAndCommit.mockClear();
    fireEvent.dragStart(childRow, { dataTransfer: makeDataTransfer() });
    const dropzone = document.querySelector('.ax-folder-dropzone') as HTMLElement;
    expect(dropzone).toHaveTextContent(t('sidebar.dropToRoot'));
    fireEvent.dragOver(dropzone);
    await act(async () => {
      fireEvent.drop(dropzone);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'folder/update',
        id: 'f1a',
        patch: expect.objectContaining({ parentId: null }),
      }),
    );
  });
});
