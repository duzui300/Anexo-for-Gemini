import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionBoard } from '@/app/overlay/SessionBoard';
import { SessionMoveMenu } from '@/app/overlay/SessionMoveMenu';
import { ConversationSection } from '@/app/sidebar/ConversationSection';
import { createDefaultDb } from '@/data/defaults';
import type { Folder } from '@/data/schema';
import type { FolderPathRow } from '@/domain/session-board';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import type { ConversationSummary } from '@/types/conversation';
import { getDeepActiveElement, useFocusLayer } from '@/ui/use-dialog-focus';
import { useMenuKeyboard } from '@/ui/use-menu-keyboard';
import { dispatchTrustedKeyDown } from './helpers';

const mocks = vi.hoisted(() => ({
  dispatchAndCommit: vi.fn(async () => undefined),
  getConversation: vi.fn(async () => null as unknown),
  currentConversationId: 'c1' as string | null,
  boardItems: [] as ConversationSummary[],
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

vi.mock('@/gemini/conversations', () => ({
  GeminiApiError: class GeminiApiError extends Error {
    status: number;
    constructor(status: number, message = 'error') {
      super(message);
      this.status = status;
    }
  },
  getConversation: mocks.getConversation,
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.currentConversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: (data: { pages: Array<{ items: ConversationSummary[] }> } | undefined) =>
    data?.pages.flatMap((page) => page.items) ?? [],
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => null,
  useConversationIndexPageStatus: () => null,
  useConversationIndex: () => ({
    data: { pages: [{ items: mocks.boardItems, total: mocks.boardItems.length }] },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    paginationPaused: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useConversationSearch: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));

const SAMPLE_ITEMS: ConversationSummary[] = [
  {
    id: 'c1',
    title: 'Alpha chat',
    createTime: Date.now() - 2000,
    updateTime: Date.now(),
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  },
  {
    id: 'c2',
    title: 'Beta chat',
    createTime: Date.now() - 3000,
    updateTime: Date.now() - 1000,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  },
];

const SAMPLE_FOLDERS: Record<string, Folder> = {
  f1: {
    id: 'f1',
    name: 'Work',
    color: 'blue',
    parentId: null,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
  },
  f2: {
    id: 'f2',
    name: 'Personal',
    color: 'green',
    parentId: null,
    order: 1,
    createdAt: 2,
    updatedAt: 2,
  },
};

const SAMPLE_FOLDER_ROWS: FolderPathRow[] = [
  { folder: SAMPLE_FOLDERS.f1!, depth: 0, parentPath: '', fullPath: 'Work' },
  { folder: SAMPLE_FOLDERS.f2!, depth: 0, parentPath: '', fullPath: 'Personal' },
];

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  mocks.dispatchAndCommit.mockClear();
  mocks.getConversation.mockReset();
  mocks.currentConversationId = 'c1';
  mocks.boardItems = SAMPLE_ITEMS;

  const db = createDefaultDb(1000);
  db.settings.features.sidebar = true;
  db.folders = { ...SAMPLE_FOLDERS };
  db.conversationFolders = { c1: 'f1' };
  useDbStore.setState({ db, hydrated: true, error: null });
});

describe('useMenuKeyboard hook', () => {
  it('supports initial focus, arrow/Home/End wrap-around, disabled skipping, Escape, and Tab in Shadow DOM', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const mount = document.createElement('div');
    shadow.appendChild(mount);

    function Harness() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement>(null);
      const menuRef = useRef<HTMLDivElement>(null);

      useMenuKeyboard({
        menuRef,
        open,
        onClose: () => setOpen(false),
        returnFocusTo: triggerRef,
      });

      return createPortal(
        <>
          <button ref={triggerRef} type="button" onClick={() => setOpen((v) => !v)}>
            Trigger
          </button>
          {open ? (
            <div ref={menuRef} role="menu">
              <button type="button" role="menuitem">
                One
              </button>
              <button type="button" role="menuitem" disabled>
                Two (disabled)
              </button>
              <button type="button" role="menuitem">
                Three
              </button>
            </div>
          ) : null}
        </>,
        mount,
      );
    }

    render(<Harness />);

    const trigger = shadow.querySelector<HTMLButtonElement>('button')!;
    trigger.focus();
    fireEvent.click(trigger);

    const items = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items).toHaveLength(3);
    const [one, , three] = items;

    expect(getDeepActiveElement()).toBe(one);

    // Untrusted synthetic navigation/dismiss events are ignored.
    fireEvent.keyDown(one!, { key: 'ArrowDown' });
    expect(getDeepActiveElement()).toBe(one);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(shadow.querySelector('[role="menu"]')).not.toBeNull();

    dispatchTrustedKeyDown(one!, { key: 'ArrowDown' });
    expect(getDeepActiveElement()).toBe(three);

    dispatchTrustedKeyDown(three!, { key: 'ArrowDown' });
    expect(getDeepActiveElement()).toBe(one);

    dispatchTrustedKeyDown(one!, { key: 'ArrowUp' });
    expect(getDeepActiveElement()).toBe(three);

    dispatchTrustedKeyDown(three!, { key: 'Home' });
    expect(getDeepActiveElement()).toBe(one);
    dispatchTrustedKeyDown(one!, { key: 'End' });
    expect(getDeepActiveElement()).toBe(three);

    const esc = dispatchTrustedKeyDown(window, { key: 'Escape', bubbles: true, cancelable: true });
    expect(esc.defaultPrevented).toBe(true);
    expect(shadow.querySelector('[role="menu"]')).toBeNull();
    expect(getDeepActiveElement()).toBe(trigger);

    fireEvent.click(trigger);
    expect(shadow.querySelector('[role="menu"]')).not.toBeNull();
    const tab = dispatchTrustedKeyDown(window, { key: 'Tab', bubbles: true, cancelable: true });
    expect(tab.defaultPrevented).toBe(true);
    expect(shadow.querySelector('[role="menu"]')).toBeNull();
    expect(getDeepActiveElement()).toBe(trigger);

    host.remove();
  });

  it('supports filter input mode with ArrowDown, ArrowUp, Enter, and IME composition guard', () => {
    const onActivateFirst = vi.fn();

    function FilterHarness() {
      const menuRef = useRef<HTMLDivElement>(null);
      const filterRef = useRef<HTMLInputElement>(null);

      useMenuKeyboard({
        menuRef,
        open: true,
        onClose: vi.fn(),
        initialFocusRef: filterRef,
        filterInputRef: filterRef,
      });

      return (
        <div ref={menuRef} role="menu">
          <input ref={filterRef} aria-label="Filter" />
          <button type="button" role="menuitem" onClick={onActivateFirst}>
            Alpha
          </button>
          <button type="button" role="menuitem">
            Beta
          </button>
        </div>
      );
    }

    render(<FilterHarness />);
    const input = screen.getByLabelText('Filter');
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' });
    const beta = screen.getByRole('menuitem', { name: 'Beta' });

    expect(document.activeElement).toBe(input);

    const home = dispatchTrustedKeyDown(input, { key: 'Home', bubbles: true, cancelable: true });
    expect(home.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);

    // Untrusted synthetic Enter in filter input must not trigger menuitem click.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onActivateFirst).not.toHaveBeenCalled();

    dispatchTrustedKeyDown(input, { key: 'Enter', isComposing: true });
    expect(onActivateFirst).not.toHaveBeenCalled();

    dispatchTrustedKeyDown(input, { key: 'Enter' });
    expect(onActivateFirst).toHaveBeenCalledTimes(1);

    dispatchTrustedKeyDown(input, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(beta);

    input.focus();
    dispatchTrustedKeyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(alpha);
  });
});

describe('ConversationSection context menu keyboard and focus', () => {
  it('sets ARIA menu attributes, enters focus inside .ax-root portal, traverses enabled items, and keeps organizer open on Escape', async () => {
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
          <ConversationSection
            items={SAMPLE_ITEMS}
            total={2}
            loading={false}
            error={null}
            hasNextPage={false}
            isFetchingNextPage={false}
            onLoadMore={vi.fn()}
            onRetry={vi.fn()}
            searchQuery=""
            selected="all"
            knownConversationIds={['c1', 'c2']}
            folders={SAMPLE_FOLDERS}
            assignments={{ c1: 'f1' }}
            bulkEnabled={true}
            exportEnabled={true}
          />
        </div>,
        axRoot,
      );
    }

    render(<DrawerHarness />);

    const menuButtons = Array.from(
      shadow.querySelectorAll<HTMLButtonElement>('.ax-conv-row__menu-btn'),
    );
    expect(menuButtons).toHaveLength(2);
    const firstTrigger = menuButtons[0]!;
    expect(firstTrigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(firstTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(firstTrigger).not.toHaveAttribute('aria-controls');

    // Open menu on first row.
    firstTrigger.focus();
    fireEvent.click(firstTrigger);

    expect(firstTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(firstTrigger).toHaveAttribute('aria-controls', 'ax-conv-menu');

    const menu = axRoot.querySelector<HTMLElement>('#ax-conv-menu.ax-conv-menu')!;
    expect(menu).not.toBeNull();
    expect(menu).toHaveAttribute('role', 'menu');

    const menuItems = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    // Unfiled, Work, Personal, Copy link, Export Markdown, Export HTML, Export PDF
    expect(menuItems).toHaveLength(7);
    expect(getDeepActiveElement()).toBe(menuItems[0]);

    // ArrowDown, End, Home, ArrowUp wrap-around.
    dispatchTrustedKeyDown(menuItems[0]!, { key: 'ArrowDown' });
    expect(getDeepActiveElement()).toBe(menuItems[1]);
    dispatchTrustedKeyDown(menuItems[1]!, { key: 'End' });
    expect(getDeepActiveElement()).toBe(menuItems[6]);
    dispatchTrustedKeyDown(menuItems[6]!, { key: 'ArrowDown' });
    expect(getDeepActiveElement()).toBe(menuItems[0]);
    dispatchTrustedKeyDown(menuItems[0]!, { key: 'ArrowUp' });
    expect(getDeepActiveElement()).toBe(menuItems[6]);
    dispatchTrustedKeyDown(menuItems[6]!, { key: 'Home' });
    expect(getDeepActiveElement()).toBe(menuItems[0]);

    // Escape closes only the menu (not the organizer drawer) and restores trigger focus.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(axRoot.querySelector('#ax-conv-menu')).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(getDeepActiveElement()).toBe(firstTrigger);

    // Tab closes the menu and restores trigger focus without leaking to the second row.
    fireEvent.click(firstTrigger);
    expect(axRoot.querySelector('#ax-conv-menu')).not.toBeNull();
    const tabEvent = dispatchTrustedKeyDown(window, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(axRoot.querySelector('#ax-conv-menu')).toBeNull();
    expect(getDeepActiveElement()).toBe(firstTrigger);

    // Toggle click closes menu and restores trigger focus.
    fireEvent.click(firstTrigger);
    expect(axRoot.querySelector('#ax-conv-menu')).not.toBeNull();
    fireEvent.click(firstTrigger);
    expect(axRoot.querySelector('#ax-conv-menu')).toBeNull();
    expect(getDeepActiveElement()).toBe(firstTrigger);

    // Completing a move action closes the menu and restores focus to trigger.
    fireEvent.click(firstTrigger);
    const personalItem = axRoot.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[2]!;
    await act(async () => {
      fireEvent.click(personalItem);
      await Promise.resolve();
    });
    expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
      kind: 'conversation/move',
      conversationId: 'c1',
      folderId: 'f2',
    });
    expect(axRoot.querySelector('#ax-conv-menu')).toBeNull();
    expect(getDeepActiveElement()).toBe(firstTrigger);

    host.remove();
  });

  it('skips disabled busy export buttons during arrow and End navigation', () => {
    // Keep export promise pending so exportingId stays active when menu is reopened.
    mocks.getConversation.mockImplementation(() => new Promise(() => {}));

    render(
      <ConversationSection
        items={SAMPLE_ITEMS}
        total={2}
        loading={false}
        error={null}
        hasNextPage={false}
        isFetchingNextPage={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        searchQuery=""
        selected="all"
        knownConversationIds={['c1', 'c2']}
        folders={SAMPLE_FOLDERS}
        assignments={{}}
        bulkEnabled={false}
        exportEnabled={true}
      />,
    );

    const triggers = screen.getAllByRole('button', { name: t('sidebar.more') });
    fireEvent.click(triggers[0]!);

    const exportMd = screen.getByRole('menuitem', { name: t('sidebar.exportMarkdown') });
    fireEvent.click(exportMd);

    // Reopen while export is still pending.
    fireEvent.click(triggers[0]!);
    const menu = screen.getByRole('menu');
    const allItems = within(menu).getAllByRole('menuitem');
    const copyLink = within(menu).getByRole('menuitem', { name: t('sidebar.copyLink') });
    expect(allItems[4]).toBeDisabled();
    expect(allItems[5]).toBeDisabled();

    // End jumps to Copy link (last enabled item), skipping disabled export buttons.
    dispatchTrustedKeyDown(allItems[0]!, { key: 'End' });
    expect(document.activeElement).toBe(copyLink);

    // ArrowDown from Copy link wraps straight back to Unfiled.
    dispatchTrustedKeyDown(copyLink, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(allItems[0]);
  });
});

describe('SessionMoveMenu and SessionBoard keyboard and focus', () => {
  it('focuses the Unfiled menuitem when folders.length === 0 and restores trigger focus on Escape', () => {
    const onClose = vi.fn();

    function EmptyFoldersHarness() {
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
              maxHeight={300}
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

    render(<EmptyFoldersHarness />);

    const unfiled = screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') });
    expect(document.activeElement).toBe(unfiled);

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move trigger' }));
  });

  it('supports filter-to-list ArrowDown/ArrowUp/Enter and skips Enter when filter has no matches', () => {
    const onChoose = vi.fn();

    render(
      <SessionMoveMenu
        top={10}
        left={10}
        up={false}
        maxHeight={300}
        folders={SAMPLE_FOLDER_ROWS}
        currentFolderId={null}
        onChoose={onChoose}
        onClose={vi.fn()}
      />,
    );

    const filterInput = screen.getByLabelText(t('board.folderFilter'));
    expect(document.activeElement).toBe(filterInput);

    const unfiled = screen.getByRole('menuitem', { name: t('sidebar.moveToUnfiled') });
    const work = screen.getByRole('menuitem', { name: 'Work' });
    const personal = screen.getByRole('menuitem', { name: 'Personal' });

    // ArrowDown from filter moves to first menuitem (Unfiled).
    dispatchTrustedKeyDown(filterInput, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(unfiled);

    // ArrowDown -> Work, End -> Personal, Home -> Unfiled.
    dispatchTrustedKeyDown(unfiled, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(work);
    dispatchTrustedKeyDown(work, { key: 'End' });
    expect(document.activeElement).toBe(personal);
    dispatchTrustedKeyDown(personal, { key: 'Home' });
    expect(document.activeElement).toBe(unfiled);

    // ArrowUp from filter moves to last menuitem (Personal).
    filterInput.focus();
    dispatchTrustedKeyDown(filterInput, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(personal);

    // Filtering and pressing Enter activates the first matching folder.
    filterInput.focus();
    fireEvent.change(filterInput, { target: { value: 'pers' } });
    dispatchTrustedKeyDown(filterInput, { key: 'Enter' });
    expect(onChoose).toHaveBeenCalledWith('f2');

    // Unmatched filter + Enter does not activate Unfiled.
    onChoose.mockClear();
    fireEvent.change(filterInput, { target: { value: 'nonexistent-folder' } });
    dispatchTrustedKeyDown(filterInput, { key: 'Enter' });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('keeps SessionBoard Escape delegation and Tab containment synchronized with SessionMoveMenu', () => {
    const onCloseBoard = vi.fn();
    renderWithQuery(<SessionBoard onClose={onCloseBoard} />);

    const folderPills = document.querySelectorAll<HTMLButtonElement>('.ax-board-card__folder');
    const moveButtons = document.querySelectorAll<HTMLButtonElement>('.ax-board-card__move');
    expect(folderPills.length).toBeGreaterThan(0);
    expect(moveButtons.length).toBeGreaterThan(0);

    const pill = folderPills[0]!;
    const moveBtn = moveButtons[0]!;
    expect(pill).toHaveAttribute('aria-haspopup', 'menu');
    expect(moveBtn).toHaveAttribute('aria-haspopup', 'menu');

    // Open move menu from card folder pill.
    pill.focus();
    fireEvent.click(pill);

    expect(pill).toHaveAttribute('aria-expanded', 'true');
    expect(pill).toHaveAttribute('aria-controls', 'ax-board-move-menu');

    const menu = screen.getByRole('menu', { name: t('sidebar.moveTo') });
    const filterInput = within(menu).getByLabelText(t('board.folderFilter'));
    expect(document.activeElement).toBe(filterInput);

    // Move to last item and press Tab: closes move menu and restores focus to pill
    // without leaking focus into SessionBoard search input or background cards.
    dispatchTrustedKeyDown(filterInput, { key: 'ArrowUp' });
    const personal = within(menu).getByRole('menuitem', { name: 'Personal' });
    expect(document.activeElement).toBe(personal);

    const tabEvent = dispatchTrustedKeyDown(window, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onCloseBoard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(pill);

    // Re-open move menu; first Escape closes only SessionMoveMenu and restores pill focus.
    fireEvent.click(pill);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onCloseBoard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(pill);

    // Second Escape closes SessionBoard.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onCloseBoard).toHaveBeenCalledTimes(1);
  });
});
