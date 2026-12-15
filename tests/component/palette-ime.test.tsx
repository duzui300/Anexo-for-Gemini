import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PromptPalette } from '../../src/app/overlay/PromptPalette';
import { CommandPalette } from '../../src/app/overlay/CommandPalette';
import { createDefaultDb } from '../../src/data/defaults';
import { useDbStore } from '../../src/stores/db-store';
import { useUiStore } from '../../src/stores/ui-store';

const mocks = vi.hoisted(() => ({
  setComposerText: vi.fn(() => true),
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/composer', () => ({
  setComposerText: mocks.setComposerText,
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
}));

vi.mock('@/platform/messaging', () => ({
  request: vi.fn(async () => true),
}));

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [],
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

function seedStores(): void {
  const db = createDefaultDb(1000);
  db.settings.features.promptLibrary = true;
  db.settings.features.sidebar = false;
  db.settings.features.rightRail = false;
  db.prompts.p1 = {
    id: 'p1',
    label: 'Unique Prompt',
    content: 'Prompt body',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 1,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
  useUiStore.setState({
    promptPaletteOpen: false,
    paletteOpen: false,
    commandCenterOpen: false,
    boardOpen: false,
    optimizerOpen: false,
  });
}

beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
});

beforeEach(() => {
  history.replaceState({}, '', '/app');
  seedStores();
  mocks.setComposerText.mockClear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('palette IME composition', () => {
  it('does not choose a prompt palette item on Enter used to commit IME text', () => {
    useUiStore.setState({ promptPaletteOpen: true });
    render(<PromptPalette />);
    const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true });

    expect(mocks.setComposerText).not.toHaveBeenCalled();
    expect(useUiStore.getState().promptPaletteOpen).toBe(true);
  });

  it('does not run the command palette selection on Enter used to commit IME text', () => {
    useUiStore.setState({ paletteOpen: true });
    render(<CommandPalette />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Unique Prompt' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true });

    expect(mocks.setComposerText).not.toHaveBeenCalled();
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });
});
