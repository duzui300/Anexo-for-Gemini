import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastHost } from '@/app/overlay/ToastHost';
import { applyCommand, type DbCommand } from '@/data/commands';
import { BUILTIN_PROMPT_PACKS, packSource } from '@/domain/prompt-packs';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import {
  aiStreamController,
  makePrompt,
  mountComposerFixture,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

const mocks = vi.hoisted(() => ({
  downloadText: vi.fn(),
  request: vi.fn(async (_message?: unknown) => true),
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const next = applyCommand(useDbStore.getState().db, command);
    useDbStore.setState({ db: next });
    return next;
  }),
}));

vi.mock('@/ai/use-ai-stream', async () => {
  const { useAiStreamMock } = await import('./helpers');
  return { useAiStream: useAiStreamMock };
});

vi.mock('@/data/import-export', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    downloadText: (filename: string, text: string) => mocks.downloadText(filename, text),
  };
});

vi.mock('@/platform/messaging', () => ({
  request: (message: unknown) => mocks.request(message),
}));

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: (command: DbCommand) => mocks.dispatchAndCommit(command),
  updateSettings: vi.fn(async () => {}),
  resetData: vi.fn(async () => {}),
}));

import { PromptLibrary } from '@/features/command-center/PromptLibrary';

function makeJsonFile(content: string, name = 'prompts.json'): File {
  const file = new File([content], name, { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => content });
  return file;
}

beforeEach(() => {
  seedOverlayDb((db) => {
    db.settings.features.promptLibrary = true;
    db.settings.features.promptOptimizer = true;
    db.settings.ai.enabled = false;
  });
  aiStreamController.resetAll();
  mocks.downloadText.mockReset();
  mocks.request.mockReset().mockResolvedValue(true);
  mocks.dispatchAndCommit.mockReset().mockImplementation(async (command: DbCommand) => {
    const next = applyCommand(useDbStore.getState().db, command);
    useDbStore.setState({ db: next });
    return next;
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetOverlayStores();
  aiStreamController.resetAll();
  resetDomFixtures();
});

describe('PromptLibrary banner, draft hydration, search, and tab navigation', () => {
  it('shows disabled banner when promptLibrary feature is disabled', () => {
    seedOverlayDb((db) => {
      db.settings.features.promptLibrary = false;
    });

    render(<PromptLibrary />);
    expect(screen.getByText(t('prompts.disabled'))).toBeInTheDocument();
  });

  it('hydrates promptDraft into the form, switches to prompts tab, and clears draft state', async () => {
    render(<PromptLibrary />);

    fireEvent.click(screen.getByRole('tab', { name: t('prompts.tabPacks') }));
    expect(screen.getByRole('tab', { name: t('prompts.tabPacks') })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    act(() => {
      useUiStore.setState({
        promptDraft: { label: 'Saved Snippet', content: 'Summarize key decisions.' },
      });
    });

    await waitFor(() => {
      expect(screen.getByLabelText(t('prompts.label'))).toHaveValue('Saved Snippet');
      expect(screen.getByLabelText(t('prompts.content'))).toHaveValue('Summarize key decisions.');
    });
    expect(screen.getByRole('tab', { name: t('prompts.tabPrompts') })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(useUiStore.getState().promptDraft).toBeNull();
  });

  it('filters prompts by label or content and shows empty state when no match', () => {
    seedOverlayDb((db) => {
      db.prompts.alpha = makePrompt({
        id: 'alpha',
        label: 'SQL Tuning',
        content: 'Analyze query execution plan',
        updatedAt: 20,
      });
      db.prompts.beta = makePrompt({
        id: 'beta',
        label: 'Release Notes',
        content: 'Draft changelog from commits',
        updatedAt: 10,
      });
    });

    render(<PromptLibrary />);
    const search = screen.getByRole('textbox', { name: t('prompts.search') });

    expect(screen.getByText('SQL Tuning')).toBeInTheDocument();
    expect(screen.getByText('Release Notes')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'changelog' } });
    expect(screen.queryByText('SQL Tuning')).toBeNull();
    expect(screen.getByText('Release Notes')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'nonexistent-needle' } });
    expect(screen.getByText(t('prompts.noResults'))).toBeInTheDocument();
  });

  it('supports click and roving-tabindex keyboard navigation between tabs', () => {
    render(<PromptLibrary />);

    const tablist = screen.getByRole('tablist', { name: t('prompts.title') });
    const promptsTab = screen.getByRole('tab', { name: t('prompts.tabPrompts') });
    const packsTab = screen.getByRole('tab', { name: t('prompts.tabPacks') });

    promptsTab.focus();
    fireEvent.keyDown(promptsTab, { key: 'ArrowRight' });
    expect(packsTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(packsTab);

    // Modifier keys and unrelated keys do not switch tabs
    fireEvent.keyDown(packsTab, { key: 'ArrowLeft', ctrlKey: true });
    expect(packsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(packsTab, { key: 'Enter' });
    expect(packsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(packsTab, { key: 'ArrowLeft' });
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(promptsTab);

    fireEvent.keyDown(tablist, { key: 'End' });
    expect(packsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tablist, { key: 'Home' });
    expect(promptsTab).toHaveAttribute('aria-selected', 'true');
  });
});

describe('PromptLibrary CRUD, pack detachment, undo, and insert', () => {
  it('creates, edits, cancels, and updates prompts, detaching pack prompts on save', async () => {
    seedOverlayDb((db) => {
      db.installedPacks['pack-1'] = {
        id: 'pack-1',
        name: 'Starter Pack',
        slug: 'starter-pack',
        version: '1.0.0',
        installedAt: 100,
      };
      db.prompts.packPrompt = makePrompt({
        id: 'packPrompt',
        label: 'Pack Prompt',
        content: 'Original pack content',
        source: packSource('pack-1'),
        updatedAt: 50,
      });
    });

    render(<PromptLibrary />);

    const labelInput = screen.getByLabelText(t('prompts.label'));
    const contentInput = screen.getByLabelText(t('prompts.content'));
    const submitBtn = screen.getByRole('button', { name: t('prompts.add') });

    expect(submitBtn).toBeDisabled();

    // Create new manual prompt
    fireEvent.change(labelInput, { target: { value: 'Daily Standup' } });
    fireEvent.change(contentInput, { target: { value: 'List yesterday, today, blockers.' } });
    expect(submitBtn).toBeEnabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText('Daily Standup')).toBeInTheDocument();
      expect(labelInput).toHaveValue('');
      expect(contentInput).toHaveValue('');
    });

    // Edit manual prompt and cancel
    const standupRow = screen.getByText('Daily Standup').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(standupRow).getByRole('button', { name: t('prompts.edit') }));

    expect(labelInput).toHaveValue('Daily Standup');
    expect(document.activeElement).toBe(labelInput);
    expect(screen.getByRole('button', { name: t('common.save') })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('common.cancel') }));
    expect(labelInput).toHaveValue('');
    expect(contentInput).toHaveValue('');
    expect(document.activeElement).toBe(labelInput);

    // Edit pack prompt -> detach hint shown -> save detaches source to 'manual'
    const packRow = screen.getByText('Pack Prompt').closest('.ax-prompt-row') as HTMLElement;
    expect(
      within(packRow).getByText(t('prompts.packBadge', { name: 'Starter Pack' })),
    ).toBeTruthy();

    fireEvent.click(within(packRow).getByRole('button', { name: t('prompts.edit') }));
    expect(screen.getByText(t('prompts.packEditDetachHint'))).toBeInTheDocument();

    fireEvent.change(contentInput, { target: { value: 'Customized pack content' } });
    fireEvent.click(screen.getByRole('button', { name: t('common.save') }));

    await waitFor(() => {
      expect(useDbStore.getState().db.prompts.packPrompt?.source).toBe('manual');
      expect(useDbStore.getState().db.prompts.packPrompt?.content).toBe('Customized pack content');
      expect(screen.queryByText(t('prompts.packEditDetachHint'))).toBeNull();
    });
  });

  it('deletes prompts with undo toast, resets active edit form, and manages focus', async () => {
    seedOverlayDb((db) => {
      db.prompts.first = makePrompt({
        id: 'first',
        label: 'First Prompt',
        content: 'First body',
        updatedAt: 200,
      });
      db.prompts.second = makePrompt({
        id: 'second',
        label: 'Second Prompt',
        content: 'Second body',
        updatedAt: 100,
      });
    });

    render(
      <>
        <PromptLibrary />
        <ToastHost />
      </>,
    );

    const firstRow = screen.getByText('First Prompt').closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(firstRow).getByRole('button', { name: t('prompts.edit') }));
    expect(screen.getByLabelText(t('prompts.label'))).toHaveValue('First Prompt');

    // Delete the prompt currently being edited -> resets form and focuses next row's insert button
    fireEvent.click(within(firstRow).getByRole('button', { name: t('common.delete') }));

    await waitFor(() => {
      expect(screen.queryByText('First Prompt')).toBeNull();
      expect(screen.getByLabelText(t('prompts.label'))).toHaveValue('');
      const secondRow = screen.getByText('Second Prompt').closest('.ax-prompt-row') as HTMLElement;
      const secondInsertBtn = within(secondRow).getByRole('button', { name: t('prompts.insert') });
      expect(document.activeElement).toBe(secondInsertBtn);
    });

    // Undo restores the deleted prompt
    const undoBtn = await screen.findByRole('button', { name: /Undo/i });
    fireEvent.click(undoBtn);
    await waitFor(() => expect(screen.getByText('First Prompt')).toBeInTheDocument());

    // Delete both prompts -> focus falls back to search input
    fireEvent.click(
      within(screen.getByText('First Prompt').closest('.ax-prompt-row') as HTMLElement).getByRole(
        'button',
        { name: t('common.delete') },
      ),
    );
    await waitFor(() => expect(screen.queryByText('First Prompt')).toBeNull());

    fireEvent.click(
      within(screen.getByText('Second Prompt').closest('.ax-prompt-row') as HTMLElement).getByRole(
        'button',
        { name: t('common.delete') },
      ),
    );
    await waitFor(() => {
      expect(screen.queryByText('Second Prompt')).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: t('prompts.search') }),
      );
    });
  });

  it('surfaces errors when save or remove fails', async () => {
    seedOverlayDb((db) => {
      db.prompts.existing = makePrompt({
        id: 'existing',
        label: 'Existing',
        content: 'Body',
      });
    });

    render(<PromptLibrary />);

    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Save rejected'));
    fireEvent.change(screen.getByLabelText(t('prompts.label')), { target: { value: 'New' } });
    fireEvent.change(screen.getByLabelText(t('prompts.content')), { target: { value: 'Body' } });
    fireEvent.click(screen.getByRole('button', { name: t('prompts.add') }));
    await waitFor(() => expect(screen.getByText('Save rejected')).toBeInTheDocument());

    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Remove rejected'));
    fireEvent.click(screen.getByRole('button', { name: t('common.delete') }));
    await waitFor(() => expect(screen.getByText('Remove rejected')).toBeInTheDocument());
  });

  it('shows no-composer error when composer is missing and handles direct insert timer and callback', () => {
    seedOverlayDb((db) => {
      db.prompts.plain = makePrompt({ id: 'plain', label: 'Plain', content: 'Hello Gemini' });
    });

    const { unmount } = render(<PromptLibrary />);
    fireEvent.click(screen.getByRole('button', { name: t('prompts.insert') }));
    expect(screen.getByText(t('palette.noComposer'))).toBeInTheDocument();
    unmount();

    vi.useFakeTimers();
    mountComposerFixture();
    const viewWithoutCallback = render(<PromptLibrary />);
    fireEvent.click(screen.getByRole('button', { name: t('prompts.insert') }));
    expect(screen.getByRole('button', { name: t('prompts.inserted') })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1_800);
    });
    expect(screen.getByRole('button', { name: t('prompts.insert') })).toBeInTheDocument();
    viewWithoutCallback.unmount();

    const onPromptInserted = vi.fn();
    render(<PromptLibrary onPromptInserted={onPromptInserted} />);
    fireEvent.click(screen.getByRole('button', { name: t('prompts.insert') }));
    expect(onPromptInserted).toHaveBeenCalledTimes(1);
  });
});

describe('PromptLibrary AI optimization', () => {
  it('hides optimize button when promptOptimizer is disabled', () => {
    seedOverlayDb((db) => {
      db.settings.features.promptOptimizer = false;
    });

    render(<PromptLibrary />);
    expect(screen.queryByRole('button', { name: t('prompts.aiOptimize') })).toBeNull();
  });

  it('shows setup notice with openSettings button when AI is disabled and clears notice on edit', () => {
    render(<PromptLibrary />);

    const contentInput = screen.getByLabelText(t('prompts.content'));
    fireEvent.change(contentInput, { target: { value: 'Make this sharper' } });
    fireEvent.click(screen.getByRole('button', { name: t('prompts.aiOptimize') }));

    expect(screen.getByText(t('prompts.aiNeedsSetup'))).toBeInTheDocument();
    expect(aiStreamController.start).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: t('optimizer.openSettings') }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });

    fireEvent.change(contentInput, { target: { value: 'Edited draft' } });
    expect(screen.queryByText(t('prompts.aiNeedsSetup'))).toBeNull();
  });

  it('streams AI rewrite in read-only mode, extracts <enhanced> content, and handles empty output', async () => {
    seedOverlayDb((db) => {
      db.settings.ai.enabled = true;
    });

    render(<PromptLibrary />);
    const labelInput = screen.getByLabelText(t('prompts.label'));
    const contentInput = screen.getByLabelText(t('prompts.content')) as HTMLTextAreaElement;

    fireEvent.change(labelInput, { target: { value: 'Code Review' } });
    fireEvent.change(contentInput, { target: { value: 'Review my PR' } });
    fireEvent.click(screen.getByRole('button', { name: t('prompts.aiOptimize') }));

    expect(aiStreamController.start).toHaveBeenCalledWith({
      kind: 'optimizer',
      input: 'Review my PR',
      context: [],
    });

    // While streaming: textarea is readOnly and action buttons are disabled
    expect(contentInput).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: t('prompts.add') })).toBeDisabled();
    expect(screen.getByRole('button', { name: t('prompts.aiOptimizing') })).toBeDisabled();

    act(() => {
      aiStreamController.emitChunk('<enhanced>Review my PR for edge cases');
    });
    expect(contentInput).toHaveAttribute('readonly');

    act(() => {
      aiStreamController.finish('<enhanced>Review my PR for edge cases and tests.</enhanced>');
    });

    await waitFor(() => {
      expect(contentInput).toHaveValue('Review my PR for edge cases and tests.');
      expect(screen.getByText(t('prompts.aiOptimized'))).toBeInTheDocument();
    });
    expect(aiStreamController.reset).toHaveBeenCalledTimes(1);
    expect(contentInput).not.toHaveAttribute('readonly');

    // Empty enhanced output sets aiEmpty error
    fireEvent.click(screen.getByRole('button', { name: t('prompts.aiOptimize') }));
    act(() => {
      aiStreamController.finish('<enhanced>   </enhanced>');
    });

    await waitFor(() => {
      expect(screen.getByText(t('prompts.aiEmpty'))).toBeInTheDocument();
    });
    expect(aiStreamController.reset).toHaveBeenCalledTimes(2);
  });

  it('shows openSettings action only for needsAiSettings error codes', () => {
    seedOverlayDb((db) => {
      db.settings.ai.enabled = true;
    });

    render(<PromptLibrary />);

    act(() => {
      aiStreamController.fail('not_configured', 'API key missing');
    });
    expect(screen.getByText('API key missing')).toBeInTheDocument();
    const openSettingsBtn = screen.getByRole('button', { name: t('optimizer.openSettings') });
    fireEvent.click(openSettingsBtn);
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });

    act(() => {
      aiStreamController.fail('host_permission_required', 'Grant host permission');
    });
    expect(screen.getByText('Grant host permission')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('optimizer.openSettings') })).toBeInTheDocument();

    act(() => {
      aiStreamController.fail('network_error', 'Upstream timeout');
    });
    expect(screen.getByText('Upstream timeout')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('optimizer.openSettings') })).toBeNull();
  });
});

describe('PromptLibrary export, non-pack import, starter packs, and pack removal', () => {
  it('exports prompts as JSON with version, timestamp, and label/content entries', async () => {
    seedOverlayDb((db) => {
      db.prompts.p1 = makePrompt({ id: 'p1', label: 'Summarize', content: 'TL;DR this' });
    });

    render(<PromptLibrary />);
    fireEvent.click(screen.getByRole('button', { name: t('prompts.export') }));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    expect(mocks.downloadText).not.toHaveBeenCalled();
    const message = mocks.request.mock.calls[0]?.[0] as {
      type: string;
      payload: { filename: string; content: string; mime: string };
    };
    expect(message.type).toBe('export:download');
    expect(message.payload.filename).toBe('anexo-prompts.json');
    expect(message.payload.mime).toBe('application/json');
    const parsed = JSON.parse(message.payload.content) as {
      version: number;
      exportedAt: string;
      prompts: { label: string; content: string }[];
    };
    expect(parsed.version).toBe(1);
    expect(typeof parsed.exportedAt).toBe('string');
    expect(parsed.prompts).toEqual([{ label: 'Summarize', content: 'TL;DR this' }]);

    mocks.request.mockRejectedValueOnce(new Error('Prompt export failed'));
    fireEvent.click(screen.getByRole('button', { name: t('prompts.export') }));
    await waitFor(() => expect(screen.getByText('Prompt export failed')).toBeInTheDocument());
  });

  it('imports single and multi-prompt non-pack JSON files and surfaces malformed import errors', async () => {
    render(<PromptLibrary />);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;

    // Single prompt -> dispatches prompt/add
    const singleJson = JSON.stringify([{ label: 'Single Import', content: 'Only one prompt' }]);
    fireEvent.change(fileInput, { target: { files: [makeJsonFile(singleJson)] } });

    await waitFor(() => expect(screen.getByText('Single Import')).toBeInTheDocument());
    expect(mocks.dispatchAndCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'prompt/add',
        prompt: expect.objectContaining({
          label: 'Single Import',
          content: 'Only one prompt',
          source: 'import',
        }),
      }),
    );
    expect(fileInput.value).toBe('');

    // Multiple prompts -> dispatches batch/apply
    const multiJson = JSON.stringify({
      prompts: [
        { label: 'Batch One', content: 'First imported' },
        { label: 'Batch Two', content: 'Second imported' },
      ],
    });
    fireEvent.change(fileInput, { target: { files: [makeJsonFile(multiJson)] } });

    await waitFor(() => expect(screen.getByText('Batch Two')).toBeInTheDocument());
    expect(mocks.dispatchAndCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'batch/apply',
        commands: expect.arrayContaining([
          expect.objectContaining({ kind: 'prompt/add' }),
          expect.objectContaining({ kind: 'prompt/add' }),
        ]),
      }),
    );

    // Malformed JSON -> shows error banner and resets input
    fireEvent.change(fileInput, { target: { files: [makeJsonFile('{not-json')] } });
    await waitFor(() => {
      const errorEl = document.querySelector('.ax-error');
      expect(errorEl).not.toBeNull();
      expect(errorEl!.textContent).toBeTruthy();
    });
    expect(fileInput.value).toBe('');

    // Valid JSON with no valid prompts -> shows parsePromptImport message
    fireEvent.change(fileInput, { target: { files: [makeJsonFile('{"prompts":[]}')] } });
    await waitFor(() => expect(screen.getByText('No valid prompts found.')).toBeInTheDocument());
  });

  it('installs starter packs, disables already-installed packs, and handles install/remove errors and form reset', async () => {
    render(
      <>
        <PromptLibrary />
        <ToastHost />
      </>,
    );

    const starter = BUILTIN_PROMPT_PACKS[0]!;

    fireEvent.click(screen.getByRole('tab', { name: t('prompts.tabPacks') }));
    expect(screen.getByText(t('prompts.packsEmpty'))).toBeInTheDocument();

    const starterCard = screen.getByText(starter.name).closest('.ax-pack-card') as HTMLElement;
    const installBtn = within(starterCard).getByRole('button', { name: t('prompts.packInstall') });

    // Install error path
    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Install failed'));
    fireEvent.click(installBtn);
    await waitFor(() => expect(screen.getByText('Install failed')).toBeInTheDocument());

    // Successful install -> button becomes disabled with packInstalled label and tab badge appears
    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(useDbStore.getState().db.installedPacks[starter.id]).toBeDefined();
      const installedStarterBtn = within(
        screen.getAllByText(starter.name)[1]!.closest('.ax-pack-card') as HTMLElement,
      ).getByRole('button', { name: t('prompts.packInstalled') });
      expect(installedStarterBtn).toBeDisabled();
      expect(
        screen.getByRole('tab', { name: new RegExp(t('prompts.tabPacks')) }),
      ).toHaveTextContent('1');
    });

    // Start editing a prompt from the installed pack
    fireEvent.click(screen.getByRole('tab', { name: t('prompts.tabPrompts') }));
    const firstPackPrompt = starter.prompts[0]!;
    const packPromptRow = screen
      .getByText(firstPackPrompt.label)
      .closest('.ax-prompt-row') as HTMLElement;
    fireEvent.click(within(packPromptRow).getByRole('button', { name: t('prompts.edit') }));
    expect(screen.getByLabelText(t('prompts.label'))).toHaveValue(firstPackPrompt.label);

    // Switch back to Packs tab and test removePack error then success (which resets edit form)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(t('prompts.tabPacks')) }));
    const removePackBtn = screen.getByRole('button', { name: t('prompts.packRemove') });

    mocks.dispatchAndCommit.mockRejectedValueOnce(new Error('Remove pack failed'));
    fireEvent.click(removePackBtn);
    await waitFor(() => expect(screen.getByText('Remove pack failed')).toBeInTheDocument());

    fireEvent.click(removePackBtn);
    await waitFor(() => {
      expect(useDbStore.getState().db.installedPacks[starter.id]).toBeUndefined();
    });

    // Switch back to Prompts tab -> edit form was reset because edited prompt belonged to removed pack
    fireEvent.click(screen.getByRole('tab', { name: t('prompts.tabPrompts') }));
    await waitFor(() => {
      expect(screen.getByLabelText(t('prompts.label'))).toHaveValue('');
      expect(screen.getByLabelText(t('prompts.content'))).toHaveValue('');
    });
  });
});
