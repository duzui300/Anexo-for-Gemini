import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SidebarApp } from '@/app/sidebar/App';
import { FolderSection, type FolderSelection } from '@/app/sidebar/FolderSection';
import { SidebarBody } from '@/app/sidebar/SidebarBody';
import { createDefaultDb } from '@/data/defaults';
import type { Folder } from '@/data/schema';
import { applyCommand, type DbCommand } from '@/data/commands';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import type { ConversationSummary } from '@/types/conversation';
import { getDeepActiveElement, useFocusLayer } from '@/ui/use-dialog-focus';
import { dispatchTrustedKeyDown } from './helpers';

const mocks = vi.hoisted(() => ({
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const current = useDbStore.getState().db;
    const next = applyCommand(current, command);
    useDbStore.setState({ db: next });
  }),
  updateSettings: vi.fn(async (patch: { ui?: { collapsedFolderIds?: string[] } }) => {
    const current = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...current,
        settings: {
          ...current.settings,
          ui: {
            ...current.settings.ui,
            ...(patch.ui ?? {}),
          },
        },
      },
    });
  }),
  showUndoToast: vi.fn(),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: mocks.updateSettings,
}));

vi.mock('@/stores/toast-store', () => ({
  showUndoToast: mocks.showUndoToast,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => null,
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [] as ConversationSummary[],
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => null,
  useConversationIndexPageStatus: () => null,
  useConversationIndex: () => ({
    data: { pages: [{ items: [], total: 0 }] },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useConversationSearch: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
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

function seedFolders(folders: Record<string, Folder>, collapsedFolderIds: string[] = []) {
  const db = createDefaultDb(1000);
  db.settings.features.sidebar = true;
  db.settings.ui.collapsedFolderIds = collapsedFolderIds;
  db.folders = folders;
  useDbStore.setState({ db, hydrated: true, error: null });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const INTERACTIVE_SELECTOR =
  'button, a[href], input, select, textarea, [role="button"], [role="treeitem"], [tabindex]';

beforeEach(() => {
  mocks.dispatchAndCommit.mockClear();
  mocks.updateSettings.mockClear();
  mocks.showUndoToast.mockClear();
  seedFolders({
    f1: makeFolder('f1', 'Alpha', { order: 100 }),
    f2: makeFolder('f2', 'Beta', { order: 200 }),
    f2a: makeFolder('f2a', 'Beta Child', { parentId: 'f2', order: 100 }),
    f3: makeFolder('f3', 'Gamma', { order: 300 }),
  });
});

describe('FolderSection ARIA tree and roving focus', () => {
  it('renders ARIA tree roles with zero nested interactive controls and single roving Tab stop', () => {
    const onSelect = vi.fn();
    const { container } = render(
      <FolderSection
        selected="f2"
        onSelect={onSelect}
        onNewFolder={vi.fn()}
        onNewSubfolder={vi.fn()}
        unfiledCount={0}
        allCount={0}
      />,
    );

    const tree = screen.getByRole('tree', { name: t('sidebar.folders') });
    const items = within(tree).getAllByRole('treeitem');
    expect(items).toHaveLength(4);

    // ARIA attributes
    expect(items[0]).toHaveAttribute('aria-level', '1');
    expect(items[0]).toHaveAttribute('aria-selected', 'false');
    expect(items[0]).not.toHaveAttribute('aria-expanded');

    expect(items[1]).toHaveAttribute('aria-level', '1');
    expect(items[1]).toHaveAttribute('aria-selected', 'true');
    expect(items[1]).toHaveAttribute('aria-expanded', 'true');

    expect(items[2]).toHaveAttribute('aria-level', '2');
    expect(items[2]).toHaveAttribute('aria-selected', 'false');
    expect(items[2]).not.toHaveAttribute('aria-expanded');

    // Zero nested interactive controls inside any treeitem or button
    for (const item of items) {
      expect(item.querySelectorAll(INTERACTIVE_SELECTOR)).toHaveLength(0);
    }
    const buttons = container.querySelectorAll('.ax-folder-row button');
    for (const btn of buttons) {
      expect(btn.querySelectorAll(INTERACTIVE_SELECTOR)).toHaveLength(0);
    }

    // Single roving Tab stop on the selected treeitem (f2)
    expect(items.map((el) => el.tabIndex)).toEqual([-1, 0, -1, -1]);
  });

  it('navigates with ArrowDown/Up/Right/Left/Home/End and selects with Enter/Space', async () => {
    function Harness() {
      const [selected, setSelected] = useState<FolderSelection>('all');
      return (
        <FolderSection
          selected={selected}
          onSelect={setSelected}
          onNewFolder={vi.fn()}
          onNewSubfolder={vi.fn()}
          unfiledCount={0}
          allCount={0}
        />
      );
    }

    render(<Harness />);
    const tree = screen.getByRole('tree');
    const getItems = () => within(tree).getAllByRole('treeitem');

    // Initially first folder (Alpha) has tabIndex=0
    expect(getItems()[0]).toHaveAttribute('tabindex', '0');
    act(() => {
      getItems()[0]!.focus();
    });
    expect(document.activeElement).toBe(getItems()[0]);

    // ArrowDown -> Beta
    fireEvent.keyDown(getItems()[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(getItems()[1]);

    // ArrowLeft on expanded Beta -> collapses Beta
    await act(async () => {
      fireEvent.keyDown(getItems()[1]!, { key: 'ArrowLeft' });
      await Promise.resolve();
    });
    expect(getItems()).toHaveLength(3);
    expect(getItems()[1]).toHaveAttribute('aria-expanded', 'false');

    // ArrowRight on collapsed Beta -> expands Beta
    await act(async () => {
      fireEvent.keyDown(getItems()[1]!, { key: 'ArrowRight' });
      await Promise.resolve();
    });
    expect(getItems()).toHaveLength(4);
    expect(getItems()[1]).toHaveAttribute('aria-expanded', 'true');

    // ArrowRight on expanded Beta -> moves focus to first child (Beta Child)
    fireEvent.keyDown(getItems()[1]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(getItems()[2]);

    // ArrowLeft on Beta Child -> moves focus to parent (Beta)
    fireEvent.keyDown(getItems()[2]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(getItems()[1]);

    // End -> Gamma, Home -> Alpha
    fireEvent.keyDown(getItems()[1]!, { key: 'End' });
    expect(document.activeElement).toBe(getItems()[3]);
    fireEvent.keyDown(getItems()[3]!, { key: 'Home' });
    expect(document.activeElement).toBe(getItems()[0]);

    // ArrowUp on first item stays on first item
    fireEvent.keyDown(getItems()[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(getItems()[0]);

    // Enter selects Alpha
    fireEvent.keyDown(getItems()[0]!, { key: 'Enter' });
    expect(getItems()[0]).toHaveAttribute('aria-selected', 'true');

    // ArrowDown -> Space selects Beta
    fireEvent.keyDown(getItems()[0]!, { key: 'ArrowDown' });
    fireEvent.keyDown(getItems()[1]!, { key: ' ' });
    expect(getItems()[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('reorders, nests, and promotes folders with Alt+Arrow shortcuts while preserving focus', async () => {
    // Collapse Alpha so nesting Beta into Alpha must also expand Alpha
    seedFolders(
      {
        f1: makeFolder('f1', 'Alpha', { order: 100 }),
        f1a: makeFolder('f1a', 'Alpha Child', { parentId: 'f1', order: 100 }),
        f2: makeFolder('f2', 'Beta', { order: 200 }),
        f3: makeFolder('f3', 'Gamma', { order: 300 }),
      },
      ['f1'],
    );

    render(
      <FolderSection
        selected="all"
        onSelect={vi.fn()}
        onNewFolder={vi.fn()}
        onNewSubfolder={vi.fn()}
        unfiledCount={0}
        allCount={0}
      />,
    );

    const tree = screen.getByRole('tree');
    const getItems = () => within(tree).getAllByRole('treeitem');
    const itemById = (id: string) =>
      tree.querySelector<HTMLDivElement>(`[role="treeitem"][data-folder-id="${id}"]`)!;

    // Focus Gamma and Alt+ArrowUp -> moves before Beta
    act(() => {
      itemById('f3').focus();
    });
    await act(async () => {
      fireEvent.keyDown(itemById('f3'), { key: 'ArrowUp', altKey: true });
      await Promise.resolve();
    });
    expect(getItems().map((el) => el.dataset.folderId)).toEqual(['f1', 'f3', 'f2']);
    expect(document.activeElement).toBe(itemById('f3'));

    // Alt+ArrowDown -> moves Gamma back after Beta
    await act(async () => {
      fireEvent.keyDown(itemById('f3'), { key: 'ArrowDown', altKey: true });
      await Promise.resolve();
    });
    expect(getItems().map((el) => el.dataset.folderId)).toEqual(['f1', 'f2', 'f3']);
    expect(document.activeElement).toBe(itemById('f3'));

    // Focus Beta and Alt+ArrowRight -> nests inside collapsed Alpha, expanding Alpha
    act(() => {
      itemById('f2').focus();
    });
    await act(async () => {
      fireEvent.keyDown(itemById('f2'), { key: 'ArrowRight', altKey: true });
      await Promise.resolve();
    });
    expect(useDbStore.getState().db.folders.f2?.parentId).toBe('f1');
    expect(useDbStore.getState().db.settings.ui.collapsedFolderIds).not.toContain('f1');
    expect(itemById('f2')).toHaveAttribute('aria-level', '2');
    expect(document.activeElement).toBe(itemById('f2'));

    // Alt+ArrowLeft on Beta -> promotes back to root after Alpha
    await act(async () => {
      fireEvent.keyDown(itemById('f2'), { key: 'ArrowLeft', altKey: true });
      await Promise.resolve();
    });
    expect(useDbStore.getState().db.folders.f2?.parentId).toBeNull();
    expect(itemById('f2')).toHaveAttribute('aria-level', '1');
    expect(document.activeElement).toBe(itemById('f2'));

    // Alt+ArrowLeft on root prevents default (no browser back) and does not dispatch
    mocks.dispatchAndCommit.mockClear();
    const altLeft = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    itemById('f2').dispatchEvent(altLeft);
    expect(altLeft.defaultPrevented).toBe(true);
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();
  });
});

describe('FolderSection portaled actions menu and RenameInput', () => {
  it('portals menu into .ax-root, disables unavailable moves, keeps drawer open on Escape, and preserves focus on moves', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const axRoot = document.createElement('div');
    axRoot.className = 'ax-root';
    shadow.appendChild(axRoot);

    const onCloseDrawer = vi.fn();

    function DrawerHarness() {
      const drawerRef = useRef<HTMLDivElement>(null);
      useFocusLayer({
        containerRef: drawerRef,
        onClose: onCloseDrawer,
        active: true,
        trapFocus: false,
      });

      return createPortal(
        <div ref={drawerRef}>
          <FolderSection
            selected="all"
            onSelect={vi.fn()}
            onNewFolder={vi.fn()}
            onNewSubfolder={vi.fn()}
            unfiledCount={0}
            allCount={0}
          />
        </div>,
        axRoot,
      );
    }

    render(<DrawerHarness />);

    const menuButtons = Array.from(
      shadow.querySelectorAll<HTMLButtonElement>('.ax-folder-row__menu-btn'),
    );
    expect(menuButtons).toHaveLength(4);

    // Open menu on first root folder (Alpha)
    const alphaTrigger = menuButtons[0]!;
    alphaTrigger.focus();
    fireEvent.click(alphaTrigger);

    expect(alphaTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(alphaTrigger).toHaveAttribute('aria-controls', 'ax-folder-menu');

    const menu = axRoot.querySelector<HTMLElement>('#ax-folder-menu.ax-folder-menu')!;
    expect(menu).not.toBeNull();
    expect(menu).toHaveAttribute('role', 'menu');

    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items).toHaveLength(9);

    // Disabled states on first root folder: Move up, Nest, Move to parent, Move to root disabled; Move down enabled
    expect(items[0]).toBeDisabled(); // Move up
    expect(items[1]).not.toBeDisabled(); // Move down
    expect(items[2]).toBeDisabled(); // Nest in previous
    expect(items[3]).toBeDisabled(); // Move to parent
    expect(items[4]).toBeDisabled(); // Move to root

    // Initial focus skips disabled Move up and lands on Move down
    expect(getDeepActiveElement()).toBe(items[1]);

    // Escape closes ONLY the menu and restores focus to trigger
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(axRoot.querySelector('#ax-folder-menu')).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(getDeepActiveElement()).toBe(alphaTrigger);

    // Open menu on subfolder (Beta Child, index 2) and click "Move to root"
    const childTrigger = menuButtons[2]!;
    fireEvent.click(childTrigger);
    const childMenu = axRoot.querySelector<HTMLElement>('#ax-folder-menu.ax-folder-menu')!;
    const childItems = Array.from(
      childMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    expect(childItems[3]).not.toBeDisabled(); // Move to parent
    expect(childItems[4]).not.toBeDisabled(); // Move to root

    await act(async () => {
      fireEvent.click(childItems[4]!); // Move to root
      await Promise.resolve();
    });
    expect(useDbStore.getState().db.folders.f2a?.parentId).toBeNull();
    const movedTreeItem = shadow.querySelector<HTMLDivElement>(
      '[role="treeitem"][data-folder-id="f2a"]',
    )!;
    expect(getDeepActiveElement()).toBe(movedTreeItem);

    host.remove();
  });

  it('isolates keydown in RenameInput and restores focus to folder row on Enter and Escape', async () => {
    const onCloseDrawer = vi.fn();

    function DrawerHarness() {
      const drawerRef = useRef<HTMLDivElement>(null);
      useFocusLayer({
        containerRef: drawerRef,
        onClose: onCloseDrawer,
        active: true,
        trapFocus: false,
      });

      return (
        <div ref={drawerRef}>
          <FolderSection
            selected="all"
            onSelect={vi.fn()}
            onNewFolder={vi.fn()}
            onNewSubfolder={vi.fn()}
            unfiledCount={0}
            allCount={0}
          />
        </div>
      );
    }

    render(<DrawerHarness />);

    const alphaTrigger = screen.getByRole('button', {
      name: t('sidebar.folderActions', { name: 'Alpha' }),
    });
    fireEvent.click(alphaTrigger);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.rename') }));

    const renameInput = screen.getByLabelText(t('sidebar.rename')) as HTMLInputElement;
    expect(document.activeElement).toBe(renameInput);

    // Arrow keys and Alt+Arrow inside RenameInput must not bubble or trigger moves
    mocks.dispatchAndCommit.mockClear();
    fireEvent.keyDown(renameInput, { key: 'ArrowDown' });
    fireEvent.keyDown(renameInput, { key: 'ArrowDown', altKey: true });
    expect(document.activeElement).toBe(renameInput);
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Escape cancels rename, keeps drawer open, and returns focus to Alpha treeitem
    fireEvent.keyDown(renameInput, { key: 'Escape' });
    expect(screen.queryByLabelText(t('sidebar.rename'))).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    const alphaItem = document.querySelector<HTMLDivElement>(
      '[role="treeitem"][data-folder-id="f1"]',
    )!;
    expect(document.activeElement).toBe(alphaItem);

    // Reopen rename, change name, press Enter -> commits and restores focus to Alpha treeitem
    fireEvent.click(
      screen.getByRole('button', { name: t('sidebar.folderActions', { name: 'Alpha' }) }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.rename') }));
    const renameInput2 = screen.getByLabelText(t('sidebar.rename')) as HTMLInputElement;
    fireEvent.change(renameInput2, { target: { value: 'Alpha Renamed' } });
    await act(async () => {
      fireEvent.keyDown(renameInput2, { key: 'Enter' });
      await Promise.resolve();
    });
    expect(useDbStore.getState().db.folders.f1?.name).toBe('Alpha Renamed');
    const renamedItem = document.querySelector<HTMLDivElement>(
      '[role="treeitem"][data-folder-id="f1"]',
    )!;
    expect(document.activeElement).toBe(renamedItem);
  });
});

describe('SidebarBody folderForm Escape and focus management', () => {
  it('closes only folderForm on Escape from swatches or buttons, restores opener focus, and focuses newly created folder', async () => {
    const onCloseDrawer = vi.fn();

    function DrawerHarness() {
      const drawerRef = useRef<HTMLDivElement>(null);
      useFocusLayer({
        containerRef: drawerRef,
        onClose: onCloseDrawer,
        active: true,
        trapFocus: false,
      });

      return (
        <div ref={drawerRef}>
          <SidebarBody open={true} />
        </div>
      );
    }

    renderWithQuery(<DrawerHarness />);

    // 1. Open folderForm via toolbar New folder button
    const newFolderBtn = screen.getByRole('button', { name: t('sidebar.newFolder') });
    newFolderBtn.focus();
    fireEvent.click(newFolderBtn);

    const swatchGroup = screen.getByRole('group', { name: t('sidebar.folderColor') });
    const redSwatch = within(swatchGroup).getByRole('button', { name: t('sidebar.colorRed') });
    redSwatch.focus();
    expect(document.activeElement).toBe(redSwatch);

    // Escape on a color swatch closes only folderForm, keeps drawer open, returns focus to opener
    fireEvent.keyDown(redSwatch, { key: 'Escape' });
    expect(screen.queryByPlaceholderText(t('sidebar.folderName'))).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(newFolderBtn);

    // 2. Open folderForm via folder row's "Add subfolder" menu item, press Escape on Cancel button
    const alphaTrigger = screen.getByRole('button', {
      name: t('sidebar.folderActions', { name: 'Alpha' }),
    });
    fireEvent.click(alphaTrigger);
    fireEvent.click(screen.getByRole('menuitem', { name: t('sidebar.addSubfolder') }));

    const cancelBtn = screen.getByRole('button', { name: t('common.cancel') });
    cancelBtn.focus();
    fireEvent.keyDown(cancelBtn, { key: 'Escape' });
    expect(screen.queryByPlaceholderText(t('sidebar.folderName'))).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(alphaTrigger);

    // 3. Create a new folder -> focus moves to the newly created folder row in the tree
    fireEvent.click(newFolderBtn);
    const nameInput = screen.getByPlaceholderText(t('sidebar.folderName'));
    fireEvent.change(nameInput, { target: { value: 'Delta' } });
    await act(async () => {
      fireEvent.submit(nameInput.closest('form')!);
      await Promise.resolve();
    });

    const created = Object.values(useDbStore.getState().db.folders).find((f) => f.name === 'Delta');
    expect(created).toBeDefined();
    const deltaTreeItem = document.querySelector<HTMLDivElement>(
      `[role="treeitem"][data-folder-id="${created!.id}"]`,
    )!;
    expect(document.activeElement).toBe(deltaTreeItem);
  });

  it('keeps SidebarApp drawer open when clicking inside portaled .ax-folder-menu', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const axRoot = document.createElement('div');
    axRoot.className = 'ax-root';
    shadow.appendChild(axRoot);

    renderWithQuery(createPortal(<SidebarApp host={host} />, axRoot));

    const launcher = shadow.querySelector<HTMLButtonElement>('.ax-sidebar-launcher')!;
    fireEvent.click(launcher);
    const drawer = shadow.querySelector<HTMLElement>('.ax-sidebar')!;
    expect(drawer).toHaveAttribute('data-open', 'true');

    const menuBtn = shadow.querySelector<HTMLButtonElement>('.ax-folder-row__menu-btn')!;
    fireEvent.click(menuBtn);
    const menu = axRoot.querySelector<HTMLElement>('#ax-folder-menu.ax-folder-menu')!;
    expect(menu).not.toBeNull();

    // PointerDown inside portaled .ax-folder-menu must not close the drawer
    fireEvent.pointerDown(menu, { button: 0 });
    expect(drawer).toHaveAttribute('data-open', 'true');

    host.remove();
  });
});
