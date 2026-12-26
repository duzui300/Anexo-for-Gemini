import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CommandPalette } from '@/app/overlay/CommandPalette';
import { OptimizerDialog } from '@/app/overlay/OptimizerDialog';
import { PromptPalette } from '@/app/overlay/PromptPalette';
import { PromptVariableModal } from '@/app/overlay/PromptVariableModal';
import { SessionBoard } from '@/app/overlay/SessionBoard';
import { RailApp } from '@/app/rail/App';
import { SidebarApp } from '@/app/sidebar/App';
import { createDefaultDb } from '@/data/defaults';
import { CommandCenter } from '@/features/command-center/CommandCenter';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';
import {
  getDeepActiveElement,
  getFocusableElements,
  hasActiveModalLayer,
  useDialogFocus,
  useFocusLayer,
} from '@/ui/use-dialog-focus';
import { dispatchTrustedKeyDown, dispatchTrustedPointerDown } from './helpers';

const mocks = vi.hoisted(() => ({
  composerEl: null as HTMLElement | null,
  lastComposerText: '',
  updateSettings: vi.fn(async () => undefined),
  streamState: {
    text: '<enhanced>Refined prompt text</enhanced>',
    status: 'done' as 'idle' | 'streaming' | 'done' | 'error',
    error: null as { code?: string; message: string } | null,
    start: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
  },
}));

vi.mock('@/gemini/composer', () => ({
  getComposerText: () => 'draft prompt',
  setComposerText: vi.fn((text: string) => {
    if (!mocks.composerEl) return false;
    mocks.lastComposerText = text;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== mocks.composerEl) {
      active.blur();
    }
    mocks.composerEl.focus();
    return true;
  }),
}));

vi.mock('@/gemini/context', () => ({
  getConversationContextForChat: vi.fn(async () => []),
}));

vi.mock('@/ai/use-ai-stream', () => ({
  useAiStream: () => mocks.streamState,
}));

vi.mock('@/platform/messaging', () => ({
  request: vi.fn(async () => true),
}));

vi.mock('@/platform/storage', () => ({
  getLocalBytesInUse: vi.fn(async () => 128),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: vi.fn(async () => undefined),
  updateSettings: mocks.updateSettings,
  resetData: vi.fn(async () => undefined),
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [],
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => null,
  useConversationIndexPageStatus: () => null,
  useConversationDetail: () => ({
    data: undefined,
    isPending: false,
    error: null,
    refetch: vi.fn(),
  }),
  conversationIndexQueryOptions: () => ({
    queryKey: ['conversations'],
    queryFn: async () => ({ items: [], nextCursor: null, total: 0 }),
  }),
  useConversationIndex: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: false,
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

vi.mock('@/app/sidebar/SidebarBody', () => ({
  SidebarBody: ({ open }: { open: boolean }) => (
    <div data-testid="sidebar-body" data-open={open}>
      <input aria-label="Search loaded conversations" />
    </div>
  ),
}));

function seedDb(): void {
  const db = createDefaultDb(1000);
  db.settings.features.sidebar = true;
  db.settings.features.promptLibrary = true;
  db.settings.features.promptOptimizer = true;
  db.settings.ai.enabled = true;
  db.prompts.p1 = {
    id: 'p1',
    label: 'Code Review',
    content: 'Review this pull request carefully.',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 2,
  };
  db.prompts.p2 = {
    id: 'p2',
    label: 'Summarize',
    content: 'Summarize the discussion in bullets.',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 1,
  };
  db.prompts.p3 = {
    id: 'p3',
    label: 'Explain Topic',
    content: 'Explain {{topic}} clearly.',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 0,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  history.replaceState({}, '', '/app');
  seedDb();
  mocks.composerEl = null;
  mocks.lastComposerText = '';
  mocks.updateSettings.mockClear();
  mocks.streamState.start.mockClear();
  mocks.streamState.cancel.mockClear();
  mocks.streamState.reset.mockClear();
  useToastStore.setState({ toast: null, undoStack: [] });
  useUiStore.setState({
    commandCenterOpen: false,
    commandCenterSection: 'general',
    boardOpen: false,
    organizerOpen: false,
    optimizerOpen: false,
    promptPaletteOpen: false,
    promptPaletteSpan: null,
    promptVariableRequest: null,
    paletteOpen: false,
    organizerRequest: null,
  });
});

describe('shared focus-layer manager', () => {
  it('routes Escape and Tab exclusively to the topmost stacked layer and restores focus to the underlying dialog', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Opener';
    document.body.appendChild(opener);
    opener.focus();

    function StackedHarness() {
      const [baseOpen, setBaseOpen] = useState(true);
      const [topOpen, setTopOpen] = useState(true);
      const baseRef = useRef<HTMLDivElement>(null);
      const baseBtnRef = useRef<HTMLButtonElement>(null);
      const topRef = useRef<HTMLDivElement>(null);
      const topFirstRef = useRef<HTMLButtonElement>(null);

      useFocusLayer({
        containerRef: baseRef,
        active: baseOpen,
        onClose: () => setBaseOpen(false),
        initialFocusRef: baseBtnRef,
      });

      useFocusLayer({
        containerRef: topRef,
        active: topOpen,
        onClose: () => setTopOpen(false),
        initialFocusRef: topFirstRef,
      });

      return (
        <>
          {baseOpen ? (
            <div ref={baseRef} role="dialog" aria-label="Base dialog">
              <button ref={baseBtnRef} type="button">
                Base action
              </button>
            </div>
          ) : null}
          {topOpen ? (
            <div ref={topRef} role="dialog" aria-label="Top dialog">
              <button ref={topFirstRef} type="button">
                Top first
              </button>
              <button type="button">Top last</button>
            </div>
          ) : null}
        </>
      );
    }

    render(<StackedHarness />);

    const topFirst = screen.getByRole('button', { name: 'Top first' });
    const topLast = screen.getByRole('button', { name: 'Top last' });
    expect(document.activeElement).toBe(topFirst);

    // Untrusted synthetic Tab and Escape events are ignored.
    fireEvent.keyDown(topFirst, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(topFirst);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Top dialog' })).toBeInTheDocument();

    // Shift+Tab wraps from first to last inside the top dialog.
    dispatchTrustedKeyDown(topFirst, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(topLast);

    // Tab wraps from last to first inside the top dialog.
    dispatchTrustedKeyDown(topLast, { key: 'Tab' });
    expect(document.activeElement).toBe(topFirst);

    // First Escape closes only the top dialog and restores focus to Base action.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Top dialog' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Base dialog' })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Base action' }));

    // Second Escape closes the base dialog and restores focus to opener.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Base dialog' })).toBeNull();
    expect(document.activeElement).toBe(opener);

    opener.remove();
  });

  it('preserves onEscape popover priority before closing the dialog', () => {
    const onClose = vi.fn();

    function PopoverDialog() {
      const [popoverOpen, setPopoverOpen] = useState(true);
      const dialogRef = useRef<HTMLDivElement>(null);
      const btnRef = useRef<HTMLButtonElement>(null);

      useDialogFocus(dialogRef, onClose, btnRef, () => {
        if (!popoverOpen) return false;
        setPopoverOpen(false);
        return true;
      });

      return (
        <div ref={dialogRef} role="dialog" aria-label="Board">
          <button ref={btnRef} type="button">
            Search
          </button>
          {popoverOpen ? <div role="menu">Move menu</div> : null}
        </div>
      );
    }

    render(<PopoverDialog />);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('falls back to fallbackReturnFocusTo when the captured return target becomes inert', () => {
    function FallbackHarness() {
      const [open, setOpen] = useState(false);
      const [inertOrigin, setInertOrigin] = useState(false);
      const dialogRef = useRef<HTMLDivElement>(null);
      const closeRef = useRef<HTMLButtonElement>(null);
      const fallbackRef = useRef<HTMLButtonElement>(null);

      useFocusLayer({
        containerRef: dialogRef,
        active: open,
        onClose: () => setOpen(false),
        initialFocusRef: closeRef,
        fallbackReturnFocusTo: fallbackRef,
      });

      return (
        <>
          <button ref={fallbackRef} type="button">
            Fallback launcher
          </button>
          <div inert={inertOrigin || undefined}>
            <button
              type="button"
              onClick={() => {
                setOpen(true);
                setInertOrigin(true);
              }}
            >
              Inert trigger
            </button>
          </div>
          {open ? (
            <div ref={dialogRef} role="dialog" aria-label="Modal">
              <button ref={closeRef} type="button" onClick={() => setOpen(false)}>
                Close modal
              </button>
            </div>
          ) : null}
        </>
      );
    }

    render(<FallbackHarness />);
    const trigger = screen.getByRole('button', { name: 'Inert trigger' });
    trigger.focus();
    fireEvent.click(trigger);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close modal' }));

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fallback launcher' }));
  });

  it('restores focus across Shadow DOM boundaries', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowOpener = document.createElement('button');
    shadowOpener.textContent = 'Shadow opener';
    shadow.appendChild(shadowOpener);
    shadowOpener.focus();

    function ShadowDialogInner({ onClose }: { onClose: () => void }) {
      const dialogRef = useRef<HTMLDivElement>(null);
      const inputRef = useRef<HTMLInputElement>(null);
      useDialogFocus(dialogRef, onClose, inputRef);
      return (
        <div ref={dialogRef} role="dialog" aria-label="Shadow modal">
          <input ref={inputRef} aria-label="Modal input" />
        </div>
      );
    }

    function ShadowDialog() {
      const [open, setOpen] = useState(true);
      if (!open) return null;
      return <ShadowDialogInner onClose={() => setOpen(false)} />;
    }

    render(<ShadowDialog />);
    expect(getDeepActiveElement()).toBe(screen.getByLabelText('Modal input'));

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(getDeepActiveElement()).toBe(shadowOpener);

    host.remove();
  });
});

describe('organizer drawer and stacked overlay integration', () => {
  it('moves focus into the organizer drawer on open and restores launcherRef on Escape or Close button', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    render(<SidebarApp host={host} />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    launcher.focus();
    fireEvent.click(launcher);

    const drawer = document.getElementById('anexo-organizer-panel')!;
    expect(drawer.contains(document.activeElement)).toBe(true);

    // Tab is NOT trapped inside the non-modal drawer.
    const tabEvent = dispatchTrustedKeyDown(window, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    expect(tabEvent.defaultPrevented).toBe(false);

    // Escape closes the drawer and restores focus to launcherRef.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(launcher);

    // Opening via organizerRequest moves focus into the drawer; Close button restores launcherRef.
    act(() => {
      useUiStore.getState().requestOrganizer('all');
    });
    expect(drawer.contains(document.activeElement)).toBe(true);

    const closeBtn = drawer.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('sidebar.closeOrganizer')}"]`,
    )!;
    fireEvent.click(closeBtn);
    expect(document.activeElement).toBe(launcher);

    host.remove();
  });

  it('hands off launcherRef when opening CommandPalette from the organizer header and restores it on Escape', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    function Harness() {
      const paletteOpen = useUiStore((state) => state.paletteOpen);
      return (
        <>
          <SidebarApp host={host} />
          {paletteOpen ? <CommandPalette /> : null}
        </>
      );
    }

    render(<Harness />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    launcher.focus();
    fireEvent.click(launcher);

    const quickSwitchBtn = screen.getByRole('button', { name: t('palette.title') });
    quickSwitchBtn.focus();
    fireEvent.click(quickSwitchBtn);

    expect(useUiStore.getState().paletteOpen).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('combobox', { name: t('palette.placeholder') }),
    );

    // Pressing Escape closes CommandPalette and returns focus to launcherRef instead of inert header button.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(document.activeElement).toBe(launcher);

    host.remove();
  });

  it('moves focus into the organizer drawer when launched from CommandPalette instead of restoring focus to Gemini', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const composer = document.createElement('div');
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    composer.focus();

    function Harness() {
      const paletteOpen = useUiStore((state) => state.paletteOpen);
      return (
        <>
          <SidebarApp host={host} />
          {paletteOpen ? <CommandPalette /> : null}
        </>
      );
    }

    useUiStore.setState({ paletteOpen: true });
    render(<Harness />);

    const openOrganizerOption = screen.getByRole('option', { name: t('palette.openOrganizer') });
    fireEvent.click(openOrganizerOption);

    const drawer = document.getElementById('anexo-organizer-panel')!;
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(composer);

    composer.remove();
    host.remove();
  });

  it('traps Tab in CommandPalette and closes only CommandPalette on Escape when stacked over CommandCenter', async () => {
    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      const paletteOpen = useUiStore((state) => state.paletteOpen);
      return (
        <>
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
          {paletteOpen ? <CommandPalette /> : null}
        </>
      );
    }

    useUiStore.setState({ commandCenterOpen: true, paletteOpen: false });
    renderWithQuery(<Harness />);
    await act(async () => {
      await Promise.resolve();
    });

    const ccClose = screen.getByRole('button', { name: t('common.close') });
    expect(document.activeElement).toBe(ccClose);

    act(() => {
      useUiStore.getState().openPalette();
    });

    const paletteInput = screen.getByRole('combobox', { name: t('palette.placeholder') });
    expect(document.activeElement).toBe(paletteInput);

    // Tab stays trapped inside CommandPalette.
    const tabEvent = dispatchTrustedKeyDown(window, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(paletteInput);

    // First Escape closes only CommandPalette and keeps CommandCenter open with focus restored.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    expect(document.activeElement).toBe(ccClose);
  });
});

describe('composer handoff and hidden input / option exclusion', () => {
  it('keeps focus on Gemini composer after applying a prompt from OptimizerDialog', async () => {
    const composer = document.createElement('div');
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    mocks.composerEl = composer;

    const polishChip = document.createElement('button');
    polishChip.className = 'ax-optimize-chip';
    polishChip.textContent = 'Polish';
    document.body.appendChild(polishChip);
    polishChip.focus();

    useUiStore.setState({ optimizerOpen: true, optimizerInput: 'draft prompt' });
    render(<OptimizerDialog />);

    await act(async () => {
      await Promise.resolve();
    });

    const useBtn = screen.getByRole('button', { name: t('optimizer.use') });
    expect(useBtn).toBeEnabled();
    fireEvent.click(useBtn);

    expect(useUiStore.getState().optimizerOpen).toBe(false);
    expect(document.activeElement).toBe(composer);

    polishChip.remove();
    composer.remove();
  });

  it('keeps focus on Gemini composer after choosing a prompt in PromptPalette and sets tabIndex=-1 on options', () => {
    const composer = document.createElement('div');
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    mocks.composerEl = composer;

    const priorBtn = document.createElement('button');
    priorBtn.textContent = 'Prior';
    document.body.appendChild(priorBtn);
    priorBtn.focus();

    useUiStore.setState({ promptPaletteOpen: true });
    render(<PromptPalette />);

    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option).toHaveAttribute('tabindex', '-1');
    }

    const dialog = screen.getByRole('dialog');
    const focusables = getFocusableElements(dialog);
    expect(focusables).toEqual([screen.getByRole('combobox')]);

    fireEvent.click(options[0]!);
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
    expect(document.activeElement).toBe(composer);

    priorBtn.remove();
    composer.remove();
  });

  it('skips prior focus restoration when PromptPalette transitions to CommandCenter', async () => {
    const priorBtn = document.createElement('button');
    priorBtn.textContent = 'Prior';
    document.body.appendChild(priorBtn);
    priorBtn.focus();

    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      return (
        <>
          <PromptPalette />
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
        </>
      );
    }

    useUiStore.setState({ promptPaletteOpen: true });
    renderWithQuery(<Harness />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'nonexistent-query-xyz' } });

    const openLibraryBtn = screen.getByRole('button', { name: t('prompts.openLibrary') });
    fireEvent.click(openLibraryBtn);
    await act(async () => {
      await Promise.resolve();
    });

    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    expect(document.activeElement).not.toBe(priorBtn);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);

    priorBtn.remove();
  });

  it('excludes hidden file inputs from focusable controls in CommandCenter and PromptLibrary', async () => {
    useUiStore.setState({ commandCenterOpen: true, commandCenterSection: 'general' });
    const { rerender } = renderWithQuery(<CommandCenter onClose={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    const generalDialog = screen.getByRole('dialog');
    const generalFocusables = getFocusableElements(generalDialog);
    expect(
      generalFocusables.some(
        (element) => element instanceof HTMLInputElement && element.type === 'file',
      ),
    ).toBe(false);

    act(() => {
      useUiStore.setState({ commandCenterOpen: true, commandCenterSection: 'library' });
    });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <CommandCenter onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    const libraryDialog = screen.getByRole('dialog');
    const libraryFocusables = getFocusableElements(libraryDialog);
    expect(
      libraryFocusables.some(
        (element) => element instanceof HTMLInputElement && element.type === 'file',
      ),
    ).toBe(false);
  });
});

describe('cross-surface focus handoff and modal containment', () => {
  it('pulls programmatic background focus back into the active trapping modal while allowing portaled menus', async () => {
    const backgroundBtn = document.createElement('button');
    backgroundBtn.textContent = 'Background';
    document.body.appendChild(backgroundBtn);

    const portaledMenu = document.createElement('div');
    portaledMenu.setAttribute('role', 'menu');
    const menuItem = document.createElement('button');
    menuItem.setAttribute('role', 'menuitem');
    menuItem.textContent = 'Menu item';
    portaledMenu.appendChild(menuItem);
    document.body.appendChild(portaledMenu);

    function ModalHarness() {
      const [open, setOpen] = useState(true);
      const dialogRef = useRef<HTMLDivElement>(null);
      const firstBtnRef = useRef<HTMLButtonElement>(null);
      useDialogFocus(dialogRef, () => setOpen(false), firstBtnRef);
      if (!open) return null;
      return (
        <div ref={dialogRef} role="dialog" aria-label="Contained modal">
          <button ref={firstBtnRef} type="button">
            Modal button
          </button>
        </div>
      );
    }

    const { unmount } = render(<ModalHarness />);
    expect(hasActiveModalLayer()).toBe(true);

    const modalBtn = screen.getByRole('button', { name: 'Modal button' });
    expect(document.activeElement).toBe(modalBtn);

    await act(async () => {
      backgroundBtn.focus();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(modalBtn);

    await act(async () => {
      menuItem.focus();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(menuItem);

    unmount();
    expect(hasActiveModalLayer()).toBe(false);
    portaledMenu.remove();
    backgroundBtn.remove();
  });

  it('keeps RailApp open when clicking inside CommandCenter opened from rail Settings and restores focus to Settings on Escape', () => {
    const db = useDbStore.getState().db;
    db.settings.features.rightRail = true;
    db.settings.ui.railOpen = true;
    db.settings.ui.railTab = 'notes';
    useDbStore.setState({ db: { ...db } });

    const host = document.createElement('div');
    host.id = 'anexo-rail-host';
    document.body.appendChild(host);

    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      return (
        <>
          <RailApp host={host} />
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
        </>
      );
    }

    renderWithQuery(<Harness />);

    const railSettingsBtn = screen.getByRole('button', { name: t('overlay.openSettings') });
    railSettingsBtn.focus();
    fireEvent.click(railSettingsBtn);

    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    expect(hasActiveModalLayer()).toBe(true);

    // Clicking inside CommandCenter must not collapse RailApp underneath.
    const dialog = screen.getByRole('dialog', { name: t('settings.title') });
    dispatchTrustedPointerDown(dialog, { button: 0 });
    expect(mocks.updateSettings).not.toHaveBeenCalledWith({ ui: { railOpen: false } });

    // Escape closes CommandCenter and restores focus to the rail Settings button.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(document.activeElement).toBe(railSettingsBtn);

    host.remove();
  });

  it('closes SidebarApp cleanly when opening CommandCenter from header Settings and restores launcherRef on Escape', () => {
    const host = document.createElement('div');
    host.id = 'anexo-sidebar-host';
    document.body.appendChild(host);

    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      return (
        <>
          <SidebarApp host={host} />
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
        </>
      );
    }

    renderWithQuery(<Harness />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    launcher.focus();
    fireEvent.click(launcher);
    expect(useUiStore.getState().organizerOpen).toBe(true);

    const settingsBtn = screen.getByRole('button', { name: t('sidebar.openSettings') });
    settingsBtn.focus();
    fireEvent.click(settingsBtn);

    expect(useUiStore.getState().organizerOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(document.activeElement).toBe(launcher);

    host.remove();
  });

  it('preserves the pre-palette return target when CommandPalette launches OrganizerDrawer, SessionBoard, CommandCenter, or PromptVariableModal', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const priorBtn = document.createElement('button');
    priorBtn.textContent = 'Prior trigger';
    document.body.appendChild(priorBtn);

    function Harness() {
      const paletteOpen = useUiStore((state) => state.paletteOpen);
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      const boardOpen = useUiStore((state) => state.boardOpen);
      const closeBoard = useUiStore((state) => state.closeBoard);
      return (
        <>
          <SidebarApp host={host} />
          {paletteOpen ? <CommandPalette /> : null}
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
          {boardOpen ? <SessionBoard onClose={closeBoard} /> : null}
          <PromptVariableModal />
        </>
      );
    }

    renderWithQuery(<Harness />);

    // 1. CommandPalette -> OrganizerDrawer
    priorBtn.focus();
    act(() => {
      useUiStore.getState().openPalette();
    });
    fireEvent.click(screen.getByRole('option', { name: t('palette.openOrganizer') }));
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(useUiStore.getState().organizerOpen).toBe(true);
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().organizerOpen).toBe(false);
    expect(document.activeElement).toBe(priorBtn);

    // 2. CommandPalette -> SessionBoard
    priorBtn.focus();
    act(() => {
      useUiStore.getState().openPalette();
    });
    fireEvent.click(screen.getByRole('option', { name: t('sidebar.openBoard') }));
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(useUiStore.getState().boardOpen).toBe(true);
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().boardOpen).toBe(false);
    expect(document.activeElement).toBe(priorBtn);

    // 3. CommandPalette -> CommandCenter
    priorBtn.focus();
    act(() => {
      useUiStore.getState().openPalette();
    });
    fireEvent.click(screen.getByRole('option', { name: t('settings.title') }));
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(document.activeElement).toBe(priorBtn);

    // 4. CommandPalette -> PromptVariableModal
    priorBtn.focus();
    act(() => {
      useUiStore.getState().openPalette();
    });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Explain Topic' } });
    fireEvent.click(screen.getByRole('option', { name: /Explain Topic/i }));
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(screen.getByRole('dialog', { name: t('prompts.variablesTitle') })).toBeInTheDocument();
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: t('prompts.variablesTitle') })).toBeNull();
    expect(document.activeElement).toBe(priorBtn);

    priorBtn.remove();
    host.remove();
  });

  it('preserves the pre-palette return target when PromptPalette opens CommandCenter', () => {
    const priorBtn = document.createElement('button');
    priorBtn.textContent = 'Prior trigger';
    document.body.appendChild(priorBtn);
    priorBtn.focus();

    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      return (
        <>
          <PromptPalette />
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
        </>
      );
    }

    useUiStore.setState({ promptPaletteOpen: true });
    renderWithQuery(<Harness />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'no-match-xyz' } });
    fireEvent.click(screen.getByRole('button', { name: t('prompts.openLibrary') }));

    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(document.activeElement).toBe(priorBtn);

    priorBtn.remove();
  });

  it('closes CommandCenter, shows a toast, and focuses Gemini composer when inserting plain or parameterized prompts from PromptLibrary', async () => {
    const composer = document.createElement('div');
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    mocks.composerEl = composer;

    const priorBtn = document.createElement('button');
    priorBtn.textContent = 'Prior';
    document.body.appendChild(priorBtn);

    function Harness() {
      const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
      const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
      return (
        <>
          {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
          <PromptVariableModal />
        </>
      );
    }

    // 1. Plain prompt from PromptLibrary
    priorBtn.focus();
    useUiStore.setState({ commandCenterOpen: true, commandCenterSection: 'library' });
    renderWithQuery(<Harness />);

    const plainInsertButtons = screen.getAllByRole('button', { name: t('prompts.insert') });
    // Prompts sorted by updatedAt desc: p1 (2), p2 (1), p3 (0)
    await act(async () => {
      fireEvent.click(plainInsertButtons[0]!);
      await Promise.resolve();
    });

    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(mocks.lastComposerText).toBe('Review this pull request carefully.');
    expect(useToastStore.getState().toast?.message).toBe(t('prompts.inserted'));
    expect(document.activeElement).toBe(composer);

    // 2. Parameterized prompt from PromptLibrary via PromptVariableModal
    useToastStore.setState({ toast: null, undoStack: [] });
    priorBtn.focus();
    act(() => {
      useUiStore.getState().openCommandCenter('library');
    });

    const insertButtons = screen.getAllByRole('button', { name: t('prompts.insert') });
    fireEvent.click(insertButtons[2]!);
    expect(screen.getByRole('dialog', { name: t('prompts.variablesTitle') })).toBeInTheDocument();

    const topicInput = screen.getByLabelText('topic');
    fireEvent.change(topicInput, { target: { value: 'Shadow DOM' } });
    await act(async () => {
      fireEvent.keyDown(topicInput, { key: 'Enter', ctrlKey: true });
      await Promise.resolve();
    });

    expect(screen.queryByRole('dialog', { name: t('prompts.variablesTitle') })).toBeNull();
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(mocks.lastComposerText).toBe('Explain Shadow DOM clearly.');
    expect(useToastStore.getState().toast?.message).toBe(t('prompts.inserted'));
    expect(document.activeElement).toBe(composer);

    priorBtn.remove();
    composer.remove();
  });
});
