import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SidebarApp } from '@/app/sidebar/App';
import { createDefaultDb } from '@/data/defaults';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { useFocusLayer } from '@/ui/use-dialog-focus';
import { dispatchTrustedKeyDown, dispatchTrustedPointerDown } from './helpers';

const mocks = vi.hoisted(() => ({
  locationListeners: new Set<() => void>(),
  conversationId: null as string | null,
  pendingFolder: null as string | null,
  dispatchAndCommit: vi.fn(async () => undefined),
  takePendingFolderAssignment: vi.fn(async (_id: string) => {
    const value = mocks.pendingFolder;
    mocks.pendingFolder = null;
    return value;
  }),
}));

vi.mock('@/gemini/navigation', () => ({
  onLocationChange: vi.fn((listener: () => void) => {
    mocks.locationListeners.add(listener);
    return () => {
      mocks.locationListeners.delete(listener);
    };
  }),
  buildConversationUrl: () => '/app',
  buildConversationUrlForAccount: (id: string) => `/app/${id}`,
}));

vi.mock('@/gemini/selectors', () => ({
  getConversationId: vi.fn(() => mocks.conversationId),
}));

vi.mock('@/app/sidebar/pending-folder', () => ({
  takePendingFolderAssignment: mocks.takePendingFolderAssignment,
  rememberFolderForNewChat: vi.fn(),
  clearPendingFolderForNewChat: vi.fn(),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mocks.dispatchAndCommit,
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
  useCurrentAccountKey: () => 'u/0',
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [],
  isPaginationPausedStatus: () => false,
  lastConversationPageStatus: () => null,
  useConversationIndexPageStatus: () => null,
  useConversationIndex: () => ({
    data: { pages: [{ items: [], total: 0, cursor: null }] },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  }),
  useConversationSearch: () => ({
    data: undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(async () => ({})),
    refetch: vi.fn(async () => ({})),
  }),
}));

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

function seedSidebarDb(
  options: { sidebar?: boolean; hydrated?: boolean; railOpen?: boolean } = {},
) {
  const db = createDefaultDb(1000);
  db.settings.features.sidebar = options.sidebar ?? true;
  db.settings.features.rightRail = true;
  db.settings.ui.railOpen = options.railOpen ?? false;
  db.settings.ui.railWidth = 320;
  db.folders.f1 = {
    id: 'f1',
    name: 'Projects',
    color: '#1a73e8',
    parentId: null,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  useDbStore.setState({ db, hydrated: options.hydrated ?? true, error: null });
}

function StackedModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusLayer({
    containerRef: ref,
    onClose,
    active: open,
    trapFocus: true,
  });
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-label="Mock Modal">
      <button type="button">Modal action</button>
    </div>
  );
}

let host: HTMLDivElement;
const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;

beforeEach(() => {
  mocks.locationListeners.clear();
  mocks.conversationId = null;
  mocks.pendingFolder = null;
  mocks.dispatchAndCommit.mockClear();
  mocks.takePendingFolderAssignment.mockClear();

  host = document.createElement('div');
  host.id = 'anexo-sidebar-host';
  document.body.appendChild(host);

  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  seedSidebarDb();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true });
});

describe('SidebarApp', () => {
  it('hides the host element and renders nothing when sidebar feature is disabled', () => {
    seedSidebarDb({ sidebar: false });
    const { container, rerender } = render(<SidebarApp host={host} />);

    expect(container).toBeEmptyDOMElement();
    expect(host.style.display).toBe('none');

    act(() => {
      seedSidebarDb({ sidebar: true });
    });
    rerender(<SidebarApp host={host} />);

    expect(host.style.display).toBe('');
    expect(screen.getByRole('button', { name: t('sidebar.openOrganizer') })).toBeInTheDocument();
  });

  it('toggles drawer state via launcher and syncs organizerOpen and organizerRequest with ui-store', () => {
    const { unmount } = render(<SidebarApp host={host} />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    const panel = document.getElementById('anexo-organizer-panel') as HTMLElement;

    expect(launcher).toHaveAttribute('data-open', 'false');
    expect(launcher).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('data-open', 'false');
    expect(panel).toHaveAttribute('aria-hidden', 'true');
    expect(useUiStore.getState().organizerOpen).toBe(false);

    fireEvent.click(launcher);
    expect(launcher).toHaveAttribute('data-open', 'true');
    expect(launcher).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toHaveAttribute('data-open', 'true');
    expect(panel).toHaveAttribute('aria-hidden', 'false');
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Requesting organizer while already open focuses the first focusable element inside the panel.
    const paletteBtn = screen.getByRole('button', { name: t('palette.title') });
    act(() => {
      useUiStore.getState().requestOrganizer('f1');
    });
    expect(document.activeElement).toBe(paletteBtn);

    // Close via launcher, then reopen via organizerRequest.
    fireEvent.click(launcher);
    expect(useUiStore.getState().organizerOpen).toBe(false);

    act(() => {
      useUiStore.getState().requestOrganizer('f1');
    });
    expect(useUiStore.getState().organizerOpen).toBe(true);
    expect(panel).toHaveAttribute('data-open', 'true');

    // Unmounting resets organizerOpen back to false.
    unmount();
    expect(useUiStore.getState().organizerOpen).toBe(false);
  });

  it('anchors below a top-bar Share button, ignores host/transcript Share buttons, and falls back on resize/interval', () => {
    vi.useFakeTimers();

    // Ignored: Share button inside #anexo-sidebar-host
    const hostShare = document.createElement('button');
    hostShare.setAttribute('aria-label', 'Share inside host');
    hostShare.getBoundingClientRect = () =>
      makeRect({ top: 10, bottom: 44, left: 1000, right: 1080, width: 80, height: 34 });
    host.appendChild(hostShare);

    // Ignored: Share button below the top-bar zone (rect.top >= 140)
    const transcriptShare = document.createElement('button');
    transcriptShare.setAttribute('aria-label', 'Share message');
    transcriptShare.getBoundingClientRect = () =>
      makeRect({ top: 220, bottom: 256, left: 900, right: 980, width: 80, height: 36 });
    document.body.appendChild(transcriptShare);

    // Valid: Top-bar Share button
    const topShare = document.createElement('button');
    topShare.setAttribute('aria-label', 'Share conversation');
    topShare.getBoundingClientRect = () =>
      makeRect({ top: 12, bottom: 52, left: 1120, right: 1200, width: 80, height: 40 });
    document.body.appendChild(topShare);

    render(<SidebarApp host={host} />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    // top = rect.bottom (52) + LAUNCHER_GAP (8) = 60px; right = 1280 - 1200 = 80px
    expect(launcher.style.top).toBe('60px');
    expect(launcher.style.right).toBe('80px');

    // Remove the top-bar Share button and advance the 750ms polling interval -> falls back to FALLBACK_TOP (76) + 8 = 84px
    topShare.remove();
    act(() => {
      vi.advanceTimersByTime(750);
    });
    expect(launcher.style.top).toBe('84px');
    expect(launcher.style.right).toBe('12px');

    // Re-add a top-bar Share anchor and trigger resize
    const resizedShare = document.createElement('a');
    resizedShare.setAttribute('aria-label', 'Share');
    resizedShare.getBoundingClientRect = () =>
      makeRect({ top: 16, bottom: 64, left: 1100, right: 1220, width: 120, height: 48 });
    document.body.appendChild(resizedShare);

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    // top = 64 + 8 = 72px; right = 1280 - 1220 = 60px
    expect(launcher.style.top).toBe('72px');
    expect(launcher.style.right).toBe('60px');
  });

  it('offsets panel right edge when the right rail is open', () => {
    seedSidebarDb({ railOpen: true });
    render(<SidebarApp host={host} />);

    const panel = document.getElementById('anexo-organizer-panel') as HTMLElement;
    // preferredPanelRight = 12 + 320 + 12 = 344
    expect(panel.style.right).toBe('344px');
  });

  it('header buttons open palette, board, settings, and close the drawer', () => {
    render(<SidebarApp host={host} />);

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });

    // Palette button closes drawer and opens palette
    fireEvent.click(launcher);
    fireEvent.click(screen.getByRole('button', { name: t('palette.title') }));
    expect(useUiStore.getState().organizerOpen).toBe(false);
    expect(useUiStore.getState().paletteOpen).toBe(true);

    // Board button closes drawer and opens board
    fireEvent.click(launcher);
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.openBoard') }));
    expect(useUiStore.getState().organizerOpen).toBe(false);
    expect(useUiStore.getState().boardOpen).toBe(true);

    // Settings button closes drawer and opens command center
    fireEvent.click(launcher);
    fireEvent.click(screen.getByRole('button', { name: t('sidebar.openSettings') }));
    expect(useUiStore.getState().organizerOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);

    // Header close button closes drawer
    fireEvent.click(launcher);
    const closeButtons = screen.getAllByRole('button', { name: t('sidebar.closeOrganizer') });
    fireEvent.click(closeButtons[closeButtons.length - 1]!);
    expect(useUiStore.getState().organizerOpen).toBe(false);
  });

  it('ignores portaled menu and non-left pointerdowns, closes on outside click, and respects stacked modals on Escape', () => {
    const onModalClose = vi.fn();
    const { rerender } = render(
      <>
        <SidebarApp host={host} />
        <StackedModal open={false} onClose={onModalClose} />
      </>,
    );

    const launcher = screen.getByRole('button', { name: t('sidebar.openOrganizer') });
    fireEvent.click(launcher);
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Non-left pointerdown outside does not close
    dispatchTrustedPointerDown(document.body, { button: 2 });
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Portaled .ax-conv-menu click does not close drawer
    const convMenu = document.createElement('div');
    convMenu.className = 'ax-conv-menu';
    const convMenuItem = document.createElement('button');
    convMenu.appendChild(convMenuItem);
    document.body.appendChild(convMenu);
    dispatchTrustedPointerDown(convMenuItem, { button: 0 });
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Portaled .ax-folder-menu click does not close drawer
    const folderMenu = document.createElement('div');
    folderMenu.className = 'ax-folder-menu';
    const folderMenuItem = document.createElement('button');
    folderMenu.appendChild(folderMenuItem);
    document.body.appendChild(folderMenu);
    dispatchTrustedPointerDown(folderMenuItem, { button: 0 });
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Untrusted synthetic left pointerdown outside does not close drawer
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    fireEvent.pointerDown(outside, { button: 0 });
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Trusted left pointerdown outside closes drawer
    dispatchTrustedPointerDown(outside, { button: 0 });
    expect(useUiStore.getState().organizerOpen).toBe(false);

    // Reopen drawer and stack a modal on top; Escape should close only the modal first.
    fireEvent.click(launcher);
    rerender(
      <>
        <SidebarApp host={host} />
        <StackedModal open onClose={onModalClose} />
      </>,
    );

    dispatchTrustedKeyDown(document, { key: 'Escape' });
    expect(onModalClose).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().organizerOpen).toBe(true);

    // Once the modal closes, untrusted Escape is ignored and trusted Escape closes the drawer.
    rerender(
      <>
        <SidebarApp host={host} />
        <StackedModal open={false} onClose={onModalClose} />
      </>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(useUiStore.getState().organizerOpen).toBe(true);

    dispatchTrustedKeyDown(document, { key: 'Escape' });
    expect(useUiStore.getState().organizerOpen).toBe(false);
  });

  it('assigns pending folder on location change only after hydration for valid unassigned conversations', async () => {
    seedSidebarDb({ hydrated: false });
    mocks.conversationId = 'conv-new';
    mocks.pendingFolder = 'f1';

    const { rerender } = render(<SidebarApp host={host} />);
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Hydrate: effect runs immediately and assigns conv-new -> f1
    act(() => {
      seedSidebarDb({ hydrated: true });
    });
    rerender(<SidebarApp host={host} />);

    expect(mocks.takePendingFolderAssignment).toHaveBeenCalledWith('conv-new');
    await waitFor(() => {
      expect(mocks.dispatchAndCommit).toHaveBeenCalledWith({
        kind: 'conversation/move',
        conversationId: 'conv-new',
        folderId: 'f1',
      });
    });

    mocks.dispatchAndCommit.mockClear();

    // Invalid folder id -> ignored
    mocks.conversationId = 'conv-missing-folder';
    mocks.pendingFolder = 'non-existent';
    await act(async () => {
      for (const listener of mocks.locationListeners) listener();
    });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();

    // Already assigned conversation -> ignored
    act(() => {
      const db = useDbStore.getState().db;
      useDbStore.setState({
        db: { ...db, conversationFolders: { ...db.conversationFolders, 'conv-assigned': 'f1' } },
      });
    });
    mocks.conversationId = 'conv-assigned';
    mocks.pendingFolder = 'f1';
    await act(async () => {
      for (const listener of mocks.locationListeners) listener();
    });
    expect(mocks.dispatchAndCommit).not.toHaveBeenCalled();
  });
});
