import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import { PromptLibrary } from '@/features/command-center/PromptLibrary';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const current = useDbStore.getState().db;
    const next = applyCommand(current, command);
    useDbStore.setState({ db: next });
    return next;
  }),
  updateSettings: vi.fn(async () => undefined),
  resetData: vi.fn(async () => undefined),
}));

vi.mock('@/platform/messaging', () => ({
  request: vi.fn(async () => true),
}));

vi.mock('@/ai/use-ai-stream', () => ({
  useAiStream: () => ({
    text: '',
    status: 'idle' as const,
    error: null,
    start: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
  }),
}));

function seedPrompts(): void {
  const db = createDefaultDb(1000);
  db.settings.features.promptLibrary = true;
  db.prompts = {
    first: {
      id: 'first',
      label: 'Alpha Prompt',
      content: 'Alpha body text',
      source: 'manual',
      sourceMessageId: null,
      createdAt: 300,
      updatedAt: 300,
    },
    second: {
      id: 'second',
      label: 'Beta Prompt',
      content: 'Beta body text',
      source: 'manual',
      sourceMessageId: null,
      createdAt: 200,
      updatedAt: 200,
    },
    third: {
      id: 'third',
      label: 'Gamma Prompt',
      content: 'Gamma body text',
      source: 'manual',
      sourceMessageId: null,
      createdAt: 100,
      updatedAt: 100,
    },
  };
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  seedPrompts();
  useToastStore.setState({ toast: null, undoStack: [] });
  useUiStore.setState({ promptDraft: null });
});

describe('PromptLibrary WAI-ARIA tablist and focus restoration', () => {
  it('wires horizontal tablist semantics, roving tabIndex, and Arrow/Home/End navigation with wrap', () => {
    render(<PromptLibrary />);

    const tablist = screen.getByRole('tablist', { name: t('prompts.title') });
    expect(tablist).toHaveAttribute('aria-orientation', 'horizontal');

    const promptsTab = screen.getByRole('tab', { name: t('prompts.tabPrompts') });
    const packsTab = screen.getByRole('tab', { name: t('prompts.tabPacks') });
    const promptsPanel = screen.getByRole('tabpanel');

    expect(promptsTab.id).toBeTruthy();
    expect(packsTab.id).toBeTruthy();
    expect(promptsTab).toHaveAttribute('tabindex', '0');
    expect(packsTab).toHaveAttribute('tabindex', '-1');
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');
    expect(packsTab).toHaveAttribute('aria-selected', 'false');
    expect(promptsTab).toHaveAttribute('aria-controls', promptsPanel.id);
    expect(promptsPanel).toHaveAttribute('aria-labelledby', promptsTab.id);

    act(() => {
      promptsTab.focus();
    });

    // Modifier keys and IME composition are ignored
    fireEvent.keyDown(promptsTab, { key: 'ArrowRight', ctrlKey: true });
    expect(document.activeElement).toBe(promptsTab);
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(promptsTab, { key: 'ArrowRight', altKey: true });
    expect(document.activeElement).toBe(promptsTab);

    fireEvent.keyDown(promptsTab, { key: 'ArrowRight', metaKey: true });
    expect(document.activeElement).toBe(promptsTab);

    fireEvent.keyDown(promptsTab, { key: 'ArrowRight', shiftKey: true });
    expect(document.activeElement).toBe(promptsTab);

    act(() => {
      promptsTab.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      );
    });
    expect(document.activeElement).toBe(promptsTab);
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');

    // ArrowRight moves focus and switches to Packs tab
    fireEvent.keyDown(promptsTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(packsTab);
    expect(packsTab).toHaveAttribute('tabindex', '0');
    expect(packsTab).toHaveAttribute('aria-selected', 'true');
    expect(promptsTab).toHaveAttribute('tabindex', '-1');
    expect(promptsTab).toHaveAttribute('aria-selected', 'false');

    const packsPanel = screen.getByRole('tabpanel');
    expect(packsTab).toHaveAttribute('aria-controls', packsPanel.id);
    expect(packsPanel).toHaveAttribute('aria-labelledby', packsTab.id);

    // ArrowRight wraps back to Prompts tab
    fireEvent.keyDown(packsTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(promptsTab);
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');

    // ArrowLeft wraps from Prompts to Packs tab
    fireEvent.keyDown(promptsTab, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(packsTab);
    expect(packsTab).toHaveAttribute('aria-selected', 'true');

    // Home focuses Prompts tab; End focuses Packs tab
    fireEvent.keyDown(packsTab, { key: 'Home' });
    expect(document.activeElement).toBe(promptsTab);
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(promptsTab, { key: 'End' });
    expect(document.activeElement).toBe(packsTab);
    expect(packsTab).toHaveAttribute('aria-selected', 'true');
  });

  it('focuses and scrolls the label input on edit and restores focus to it on edit cancel', () => {
    render(<PromptLibrary />);

    const labelInput = screen.getByLabelText(t('prompts.label')) as HTMLInputElement;
    const scrollSpy = vi.spyOn(labelInput, 'scrollIntoView');

    const row = screen.getByText('Beta Prompt').closest('.ax-prompt-row') as HTMLElement;
    const editButton = within(row).getByRole('button', { name: t('prompts.edit') });

    fireEvent.click(editButton);

    expect(labelInput.value).toBe('Beta Prompt');
    expect(document.activeElement).toBe(labelInput);
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    const cancelButton = screen.getByRole('button', { name: t('common.cancel') });
    act(() => {
      cancelButton.focus();
    });
    fireEvent.click(cancelButton);

    expect(labelInput.value).toBe('');
    expect(document.activeElement).toBe(labelInput);
    expect(screen.queryByRole('button', { name: t('common.cancel') })).not.toBeInTheDocument();
  });

  it('moves focus to the next row, previous row for last item, or search input when deleting prompts', async () => {
    render(<PromptLibrary />);

    // Delete first row -> focus moves to next surviving row's primary action button (Beta Prompt)
    const alphaRow = screen.getByText('Alpha Prompt').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(alphaRow).getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(screen.queryByText('Alpha Prompt')).not.toBeInTheDocument();
      const betaRow = screen.getByText('Beta Prompt').closest('.ax-prompt-row') as HTMLElement;
      const betaInsert = within(betaRow).getByRole('button', { name: t('prompts.insert') });
      expect(document.activeElement).toBe(betaInsert);
    });

    // Delete last row (Gamma Prompt) -> focus moves to previous surviving row's primary action button (Beta Prompt)
    const gammaRow = screen.getByText('Gamma Prompt').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(gammaRow).getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(screen.queryByText('Gamma Prompt')).not.toBeInTheDocument();
      const betaRow = screen.getByText('Beta Prompt').closest('.ax-prompt-row') as HTMLElement;
      const betaInsert = within(betaRow).getByRole('button', { name: t('prompts.insert') });
      expect(document.activeElement).toBe(betaInsert);
    });

    // Delete the only remaining row -> focus falls back to the search input
    const betaRow = screen.getByText('Beta Prompt').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(betaRow).getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(screen.queryByText('Beta Prompt')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: t('prompts.search') }),
      );
    });
  });

  it('focuses the search input when deleting the last matching filtered prompt', async () => {
    render(<PromptLibrary />);

    const searchInput = screen.getByRole('textbox', { name: t('prompts.search') });
    fireEvent.change(searchInput, { target: { value: 'Beta' } });

    expect(screen.getByText('Beta Prompt')).toBeInTheDocument();
    expect(screen.queryByText('Alpha Prompt')).not.toBeInTheDocument();

    const betaRow = screen.getByText('Beta Prompt').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(betaRow).getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(screen.queryByText('Beta Prompt')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(searchInput);
    });
  });
});
