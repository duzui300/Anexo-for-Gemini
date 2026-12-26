import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette, CommandPaletteShortcut } from '@/app/overlay/CommandPalette';
import type { ConversationSummary } from '@/types/conversation';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';
import {
  dispatchTrustedKeyDown,
  makeConversationSummary,
  makeFolder,
  makePrompt,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

const mocks = vi.hoisted(() => ({
  currentConversationId: 'conv-current' as string | null,
  indexItems: [] as ConversationSummary[],
  serverItems: [] as ConversationSummary[],
  serverFetching: false,
  requestPromptInsert: vi.fn<() => 'inserted' | 'modal' | 'no-composer'>(() => 'inserted'),
  exportOpenConversation: vi.fn(async () => true),
  updateSettings: vi.fn(async () => undefined),
  request: vi.fn(async () => true),
  writeText: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.currentConversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: (data: { items?: ConversationSummary[] } | undefined) => data?.items ?? [],
  useConversationIndex: () => ({
    data: { items: mocks.indexItems },
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useConversationSearch: (query: string) => ({
    data: query ? { items: mocks.serverItems } : undefined,
    isPending: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetching: Boolean(query) && mocks.serverFetching,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));

vi.mock('@/features/prompts/insert-prompt', () => ({
  requestPromptInsert: mocks.requestPromptInsert,
}));

vi.mock('@/features/export/open-chat-export', () => ({
  exportOpenConversation: mocks.exportOpenConversation,
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

let originalClipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mocks.writeText },
    writable: true,
    configurable: true,
  });

  history.replaceState({}, '', '/app/conv-current');
  mocks.currentConversationId = 'conv-current';
  mocks.indexItems = [
    makeConversationSummary({ id: 'conv-current', title: 'Current Architecture Chat' }),
    makeConversationSummary({ id: 'conv-local', title: 'Local Rust Notes' }),
  ];
  mocks.serverItems = [
    makeConversationSummary({ id: 'conv-server', title: 'Server Migration Guide' }),
  ];
  mocks.serverFetching = false;
  mocks.requestPromptInsert.mockReset().mockReturnValue('inserted');
  mocks.exportOpenConversation.mockReset().mockResolvedValue(true);
  mocks.updateSettings.mockReset().mockResolvedValue(undefined);
  mocks.request.mockReset().mockResolvedValue(true);
  mocks.writeText.mockReset().mockResolvedValue(undefined);

  seedOverlayDb((db) => {
    db.settings.features.sidebar = true;
    db.settings.features.rightRail = true;
    db.settings.features.minimap = true;
    db.settings.features.notes = true;
    db.settings.features.bookmarks = true;
    db.settings.features.followUps = 'heuristic';
    db.settings.features.export = true;
    db.settings.features.promptLibrary = true;
    db.settings.ui.railOpen = false;

    db.folders.f1 = makeFolder({ id: 'f1', name: 'Engineering', order: 100 });
    db.folders.f2 = makeFolder({ id: 'f2', name: 'Frontend', parentId: 'f1', order: 200 });
    db.folders.f3 = makeFolder({ id: 'f3', name: 'React', parentId: 'f2', order: 300 });
    db.conversationFolders['conv-local'] = 'f2';

    db.prompts.p1 = makePrompt({
      id: 'p1',
      label: 'Code Review Checklist',
      content: 'Review this diff for regressions',
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('CommandPaletteShortcut', () => {
  it('opens the command palette on Ctrl+Shift+K and Cmd+Shift+K and ignores repeat or other keys', () => {
    render(<CommandPaletteShortcut />);

    dispatchTrustedKeyDown(window, { key: 'k', ctrlKey: true, shiftKey: true, repeat: true });
    expect(useUiStore.getState().paletteOpen).toBe(false);

    dispatchTrustedKeyDown(window, { key: 'p', ctrlKey: true, shiftKey: true });
    expect(useUiStore.getState().paletteOpen).toBe(false);

    const ctrlEvent = dispatchTrustedKeyDown(window, {
      key: 'K',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(ctrlEvent.defaultPrevented).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);

    act(() => {
      useUiStore.getState().closePalette();
    });

    const metaEvent = dispatchTrustedKeyDown(window, {
      key: 'k',
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(metaEvent.defaultPrevented).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });

  it('rejects untrusted synthetic Ctrl/Cmd+Shift+K events without preventing default', () => {
    render(<CommandPaletteShortcut />);

    const untrustedEvent = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(untrustedEvent);
    });

    expect(untrustedEvent.defaultPrevented).toBe(false);
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });
});

describe('CommandPalette', () => {
  it('supports ArrowDown, ArrowUp, Home, End, Tab trap, Escape close, and backdrop close', () => {
    useUiStore.getState().openPalette();
    render(<CommandPalette />);

    const input = screen.getByRole('combobox');
    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(3);
    expect(input).toHaveAttribute('aria-activedescendant', options[0]!.id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options[1]!.id);

    fireEvent.keyDown(input, { key: 'End' });
    expect(input).toHaveAttribute('aria-activedescendant', options[options.length - 1]!.id);

    fireEvent.keyDown(input, { key: 'Home' });
    expect(input).toHaveAttribute('aria-activedescendant', options[0]!.id);

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', options[0]!.id);

    // Tab stays trapped inside the palette dialog (input is the sole tabbable control).
    input.focus();
    dispatchTrustedKeyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(input);

    // Escape closes palette.
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().paletteOpen).toBe(false);

    // Backdrop mousedown closes palette.
    act(() => {
      useUiStore.getState().openPalette();
    });
    const backdrop = document.querySelector<HTMLElement>('.ax-palette-backdrop')!;
    fireEvent.mouseDown(backdrop);
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it('executes rail, organizer, board, command center, export, copy link, and options actions', async () => {
    useUiStore.getState().openPalette();
    render(<CommandPalette />);

    // Rail action via Enter
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Toggle right panel' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: true } });
    expect(useUiStore.getState().paletteOpen).toBe(false);

    // Export Markdown action
    act(() => {
      useUiStore.getState().openPalette();
    });
    fireEvent.change(input, { target: { value: 'Export current chat as Markdown' } });
    fireEvent.click(screen.getByRole('option', { name: /Export current chat as Markdown/ }));
    expect(mocks.exportOpenConversation).toHaveBeenCalledWith({
      conversationId: 'conv-current',
      format: 'md',
    });

    // Copy link action
    fireEvent.change(input, { target: { value: 'Copy current conversation link' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Copy current conversation link/ }));
      await Promise.resolve();
    });
    expect(mocks.writeText).toHaveBeenCalledWith(expect.stringContaining('/app/conv-current'));
    expect(useToastStore.getState().toast?.message).toBe('Conversation link copied.');

    // Organizer and Board actions
    fireEvent.change(input, { target: { value: 'Open conversation organizer' } });
    fireEvent.click(screen.getByRole('option', { name: /Open conversation organizer/ }));
    expect(useUiStore.getState().organizerRequest?.folderId).toBe('all');

    fireEvent.change(input, { target: { value: 'Open session board' } });
    fireEvent.click(screen.getByRole('option', { name: /Open session board/ }));
    expect(useUiStore.getState().boardOpen).toBe(true);

    // Options action
    fireEvent.change(input, { target: { value: 'Open AI settings' } });
    fireEvent.click(screen.getByRole('option', { name: /Open AI settings/ }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });
  });

  it('merges local and server conversation search after debounce and displays searching state', () => {
    mocks.serverFetching = true;
    useUiStore.getState().openPalette();
    render(<CommandPalette />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Migration' } });

    // Before debounce completes, server items are not merged yet.
    expect(
      screen.queryByRole('option', { name: /Server Migration Guide/ }),
    ).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText('Searching…')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Server Migration Guide/ })).toBeInTheDocument();

    // Empty search state when nothing matches.
    fireEvent.change(input, { target: { value: 'zzzz-no-match-anywhere' } });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText('Nothing matches your search.')).toBeInTheDocument();
  });

  it('renders nested folder path hints and opens organizer for the chosen folder', () => {
    useUiStore.getState().openPalette();
    render(<CommandPalette />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'React' } });

    const reactFolder = screen.getByRole('option', { name: /React/ });
    expect(reactFolder).toHaveTextContent('Engineering / Frontend');

    fireEvent.click(reactFolder);
    expect(useUiStore.getState().organizerRequest?.folderId).toBe('f3');
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it('shows missing-composer notice and keeps palette open when prompt insertion fails, and closes on success', () => {
    useUiStore.getState().openPalette();
    render(<CommandPalette />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Code Review Checklist' } });

    mocks.requestPromptInsert.mockReturnValueOnce('no-composer');
    fireEvent.click(screen.getByRole('option', { name: /Code Review Checklist/ }));

    expect(screen.getByText('Open a chat before inserting a prompt.')).toBeInTheDocument();
    expect(useUiStore.getState().paletteOpen).toBe(true);

    mocks.requestPromptInsert.mockReturnValueOnce('inserted');
    fireEvent.click(screen.getByRole('option', { name: /Code Review Checklist/ }));
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });
});
