import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CommandPalette } from '@/app/overlay/CommandPalette';
import { ComposerTools } from '@/app/overlay/ComposerTools';
import { PromptPalette } from '@/app/overlay/PromptPalette';
import { PromptVariableModal } from '@/app/overlay/PromptVariableModal';
import { ToastHost } from '@/app/overlay/ToastHost';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import { CommandCenter } from '@/features/command-center/CommandCenter';
import { PromptLibrary } from '@/features/command-center/PromptLibrary';
import { getComposerText } from '@/gemini/composer';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';
import { dispatchTrustedInput, dispatchTrustedKeyDown } from './helpers';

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

vi.mock('@/platform/storage', () => ({
  getLocalBytesInUse: vi.fn(async () => 128),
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

vi.mock('@/features/conversations/hooks', () => ({
  conversationItems: () => [],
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

function renderComposer(initialText = ''): HTMLElement {
  const wrapper = document.createElement('rich-textarea');
  const editor = document.createElement('div');
  editor.className = 'ql-editor';
  editor.setAttribute('contenteditable', 'true');
  editor.setAttribute('role', 'textbox');
  const p = document.createElement('p');
  p.textContent = initialText;
  editor.appendChild(p);
  wrapper.appendChild(editor);
  document.body.appendChild(wrapper);
  return editor;
}

function seedDb(): void {
  const db = createDefaultDb(1000);
  db.settings.features.promptLibrary = true;
  db.settings.features.sidebar = false;
  db.settings.features.rightRail = false;
  db.prompts.plain = {
    id: 'plain',
    label: 'Plain Prompt',
    content: 'Please summarize this cleanly.',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 1,
  };
  db.prompts.templated = {
    id: 'templated',
    label: 'Topic Review',
    content: 'Explain {{topic}} in a {{tone:concise}} way. Repeat {{topic}} key takeaways.',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 2,
    updatedAt: 2,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  document.body.innerHTML = '';
  history.replaceState({}, '', '/app');
  seedDb();
  useToastStore.setState({ toast: null, undoStack: [] });
  useUiStore.setState({
    commandCenterOpen: false,
    commandCenterSection: 'library',
    promptPaletteOpen: false,
    promptPaletteSpan: null,
    promptVariableRequest: null,
    paletteOpen: false,
    promptDraft: null,
  });
});

describe('variable fill modal across all insertion surfaces', () => {
  it('opens modal from PromptPalette, keeps modal open on plain Enter, and inserts via Insert button', () => {
    renderComposer('');
    useUiStore.setState({ promptPaletteOpen: true });

    render(
      <>
        <PromptPalette />
        <PromptVariableModal />
      </>,
    );

    fireEvent.click(screen.getByRole('option', { name: /Topic Review/i }));

    // Modal opens with textareas for topic (empty) and tone (default: concise).
    const dialog = screen.getByRole('dialog', { name: 'Fill prompt variables' });
    expect(dialog).toBeInTheDocument();

    const topicInput = screen.getByLabelText('topic');
    const toneInput = screen.getByLabelText('tone');
    expect(topicInput.tagName).toBe('TEXTAREA');
    expect(toneInput.tagName).toBe('TEXTAREA');
    expect(document.activeElement).toBe(topicInput);
    expect(toneInput).toHaveValue('concise');

    fireEvent.change(topicInput, { target: { value: 'WebSockets' } });
    expect(dialog).toHaveTextContent(
      'Explain WebSockets in a concise way. Repeat WebSockets key takeaways.',
    );

    fireEvent.keyDown(topicInput, { key: 'Enter' });

    expect(screen.getByRole('dialog', { name: 'Fill prompt variables' })).toBeInTheDocument();
    expect(getComposerText()).toBe('');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Insert' }));

    expect(screen.queryByRole('dialog', { name: 'Fill prompt variables' })).toBeNull();
    expect(getComposerText()).toBe(
      'Explain WebSockets in a concise way. Repeat WebSockets key takeaways.',
    );
  });

  it('preserves pasted multiline text in both preview and inserted composer text', async () => {
    const user = userEvent.setup();
    const composer = renderComposer('');
    useUiStore.setState({ promptPaletteOpen: true });

    render(
      <>
        <PromptPalette />
        <PromptVariableModal />
      </>,
    );

    fireEvent.click(screen.getByRole('option', { name: /Topic Review/i }));

    const dialog = screen.getByRole('dialog', { name: 'Fill prompt variables' });
    const topicInput = screen.getByLabelText('topic');
    const multilineValue = 'const a = 1;\nconst b = 2;\nreturn a + b;';

    await user.click(topicInput);
    await user.paste(multilineValue);

    expect(topicInput).toHaveValue(multilineValue);

    const expectedResolved = `Explain ${multilineValue} in a concise way. Repeat ${multilineValue} key takeaways.`;
    const preview = dialog.querySelector('.ax-var-modal__preview');
    expect(preview).not.toBeNull();
    expect(preview!.textContent).toBe(expectedResolved);

    fireEvent.keyDown(topicInput, { key: 'Enter', ctrlKey: true });

    expect(screen.queryByRole('dialog', { name: 'Fill prompt variables' })).toBeNull();
    const composerLines = Array.from(composer.querySelectorAll('p')).map((p) => p.textContent);
    expect(composerLines.join('\n')).toBe(expectedResolved);
  });

  it('bypasses modal for plain prompts and inserts directly from PromptLibrary', () => {
    renderComposer('');
    render(
      <>
        <PromptLibrary />
        <PromptVariableModal />
      </>,
    );

    const insertButtons = screen.getAllByRole('button', { name: 'Insert' });
    // Prompts are sorted by updatedAt desc: templated (0), plain (1).
    fireEvent.click(insertButtons[1]!);

    expect(screen.queryByRole('dialog', { name: 'Fill prompt variables' })).toBeNull();
    expect(getComposerText()).toBe('Please summarize this cleanly.');
  });

  it('cancels on Escape without modifying the composer when stacked over CommandCenter', async () => {
    renderComposer('keep this draft');
    useUiStore.setState({ commandCenterOpen: true, commandCenterSection: 'library' });

    renderWithQuery(
      <>
        <CommandCenter onClose={() => useUiStore.getState().closeCommandCenter()} />
        <PromptVariableModal />
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const insertButtons = screen.getAllByRole('button', { name: 'Insert' });
    fireEvent.click(insertButtons[0]!);

    expect(screen.getByRole('dialog', { name: 'Fill prompt variables' })).toBeInTheDocument();

    dispatchTrustedKeyDown(window, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Fill prompt variables' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Command Center' })).toBeInTheDocument();
    expect(getComposerText()).toBe('keep this draft');
  });

  it('opens variable modal from CommandPalette and submits with Ctrl+Enter', () => {
    renderComposer('');
    useUiStore.setState({ paletteOpen: true });

    render(
      <>
        <CommandPalette />
        <PromptVariableModal />
      </>,
    );

    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'Topic Review' } });
    fireEvent.click(screen.getByRole('option', { name: /Topic Review/i }));

    const topicInput = screen.getByLabelText('topic');
    fireEvent.change(topicInput, { target: { value: 'GraphQL' } });
    fireEvent.keyDown(topicInput, { key: 'Enter', ctrlKey: true });

    expect(getComposerText()).toBe(
      'Explain GraphQL in a concise way. Repeat GraphQL key takeaways.',
    );
  });
});

describe('mid-draft // trigger via ComposerTools', () => {
  it('opens PromptPalette mid-draft and replaces only // while preserving earlier text', () => {
    const composer = renderComposer('Review this //');

    render(
      <>
        <ComposerTools />
        <PromptPalette />
        <PromptVariableModal />
      </>,
    );

    dispatchTrustedInput(composer);
    expect(useUiStore.getState().promptPaletteOpen).toBe(true);

    fireEvent.click(screen.getByRole('option', { name: /Plain Prompt/i }));
    expect(getComposerText()).toBe('Review this Please summarize this cleanly.');
  });

  it('does not open PromptPalette when typing a URL like https://example.com', () => {
    const composer = renderComposer('https://');
    render(<ComposerTools />);

    dispatchTrustedInput(composer);
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);

    composer.textContent = 'https://example.com';
    dispatchTrustedInput(composer);
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
  });
});

describe('PromptLibrary Packs tab and JSON importer', () => {
  it('imports a pack manifest JSON, detaches edited prompts, and removes/restores pack atomically with undo', async () => {
    render(
      <>
        <PromptLibrary />
        <ToastHost />
      </>,
    );

    const packJson = JSON.stringify({
      id: 'pack-custom',
      name: 'QA Pack',
      slug: 'qa-pack',
      version: '2.0.0',
      prompts: [
        { label: 'Bug Triage', content: 'Triage {{issue}}' },
        { label: 'Test Matrix', content: 'List test cases for {{feature}}' },
      ],
    });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([packJson], 'qa-pack.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => packJson });

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(useDbStore.getState().db.installedPacks['pack-custom']).toBeDefined();
    });

    // Importer switches to Packs tab and displays the installed pack.
    const qaHeading = await screen.findByText('QA Pack');
    const qaCard = qaHeading.closest('.ax-pack-card') as HTMLElement;
    expect(qaCard).not.toBeNull();
    expect(within(qaCard).getByText('v2.0.0')).toBeInTheDocument();
    expect(within(qaCard).getByText('2 prompts')).toBeInTheDocument();

    // Remove the pack and verify undo toast restores both pack and prompts.
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    await waitFor(() => {
      expect(useDbStore.getState().db.installedPacks['pack-custom']).toBeUndefined();
    });
    expect(
      Object.values(useDbStore.getState().db.prompts).filter(
        (prompt) => prompt.source === 'pack:pack-custom',
      ),
    ).toHaveLength(0);

    const undoButton = await screen.findByRole('button', { name: /Undo/i });
    fireEvent.click(undoButton);

    await waitFor(() => {
      expect(useDbStore.getState().db.installedPacks['pack-custom']).toBeDefined();
    });
    expect(
      Object.values(useDbStore.getState().db.prompts).filter(
        (prompt) => prompt.source === 'pack:pack-custom',
      ),
    ).toHaveLength(2);
  });
});
