import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getCopilotUndoStorageKey, SessionCopilot } from '../../src/app/overlay/SessionCopilot';
import { createDefaultDb } from '../../src/data/defaults';
import type { Folder } from '../../src/data/schema';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';
import { runLatestUndo, useToastStore } from '../../src/stores/toast-store';
import type { ConversationSummary } from '../../src/types/conversation';

const streamMock = vi.hoisted(() => {
  type StreamStatus = 'idle' | 'streaming' | 'done' | 'error';
  const state = {
    current: {
      text: '',
      status: 'idle' as StreamStatus,
      error: null as { code: string; message: string } | null,
    },
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const set = (next: typeof state.current) => {
    state.current = next;
    emit();
  };
  return {
    state,
    listeners,
    set,
    start: vi.fn((_req?: unknown) => {
      set({ text: '', status: 'streaming', error: null });
    }),
    cancel: vi.fn(() => {
      set({
        text: '',
        status: state.current.status === 'streaming' ? 'idle' : state.current.status,
        error: null,
      });
    }),
    reset: vi.fn(() => {
      set({ text: '', status: 'idle', error: null });
    }),
  };
});

const mockDispatch = vi.hoisted(() => vi.fn(async (_cmd?: unknown) => ({})));
const mockRequest = vi.hoisted(() => vi.fn(async (_msg?: unknown) => true));
const storageMap = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@/platform/storage', () => ({
  STORAGE_PREFIX: 'anexo:',
  getLocal: vi.fn(async (key: string) => storageMap.get(key)),
  setLocal: vi.fn(async (key: string, value: unknown) => {
    storageMap.set(key, structuredClone(value));
  }),
  removeLocal: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      storageMap.delete(key);
    }
  }),
}));

vi.mock('@/ai/use-ai-stream', async () => {
  const React = await import('react');
  return {
    useAiStream: () => {
      const snapshot = React.useSyncExternalStore(
        (listener: () => void) => {
          streamMock.listeners.add(listener);
          return () => {
            streamMock.listeners.delete(listener);
          };
        },
        () => streamMock.state.current,
        () => streamMock.state.current,
      );
      return {
        ...snapshot,
        start: streamMock.start,
        cancel: streamMock.cancel,
        reset: streamMock.reset,
      };
    },
  };
});

vi.mock('@/stores/actions', () => ({
  dispatchAndCommit: mockDispatch,
}));

vi.mock('@/platform/messaging', () => ({
  request: mockRequest,
}));

vi.mock('@/ui/Markdown', async () => {
  const React = await import('react');
  return {
    Markdown: ({ text }: { text: string }) =>
      React.createElement('div', { 'data-testid': 'markdown' }, text),
  };
});

function makeConversation(id: string, title = `Chat ${id}`): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

function makeFolder(id: string, name: string, parentId: string | null = null, order = 100): Folder {
  return {
    id,
    name,
    color: null,
    parentId,
    order,
    createdAt: 1,
    updatedAt: 1,
  };
}

function seedDb(options?: {
  aiEnabled?: boolean;
  folders?: Record<string, Folder>;
  conversationFolders?: Record<string, string>;
}): void {
  const db = createDefaultDb(1000);
  db.settings.ai.enabled = options?.aiEnabled ?? true;
  db.folders = options?.folders ?? {
    f1: makeFolder('f1', 'Work'),
  };
  db.conversationFolders = options?.conversationFolders ?? {};
  useDbStore.setState({ db, hydrated: true, error: null });
}

interface RenderOptions {
  conversations?: ConversationSummary[];
  noteCounts?: Map<string, number>;
  bookmarkCounts?: Map<string, number>;
  activeConversationId?: string | null;
  onClose?: () => void;
}

function renderCopilot(options: RenderOptions = {}) {
  const onClose = options.onClose ?? vi.fn();
  const result = render(
    <SessionCopilot
      conversations={options.conversations ?? [makeConversation('c1'), makeConversation('c2')]}
      noteCounts={options.noteCounts ?? new Map()}
      bookmarkCounts={options.bookmarkCounts ?? new Map()}
      activeConversationId={options.activeConversationId ?? null}
      onClose={onClose}
    />,
  );
  return { ...result, onClose };
}

function submitPrompt(text: string): void {
  const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);
}

beforeEach(() => {
  streamMock.set({ text: '', status: 'idle', error: null });
  streamMock.start.mockClear();
  streamMock.cancel.mockClear();
  streamMock.reset.mockClear();
  mockDispatch.mockReset();
  mockDispatch.mockImplementation(async () => ({}));
  mockRequest.mockReset();
  mockRequest.mockImplementation(async () => true);
  storageMap.clear();
  useToastStore.setState({ toast: null, undoStack: [] });
  seedDb();
});

describe('SessionCopilot AI-disabled setup and header', () => {
  it('renders setup view when AI is disabled, sends ui:openOptions, and ignores rejections', async () => {
    seedDb({ aiEnabled: false });
    mockRequest.mockRejectedValueOnce(new Error('Extension context invalidated'));

    const { onClose } = renderCopilot();

    expect(screen.getByText(t('copilot.configure'))).toBeInTheDocument();
    const openBtn = screen.getByRole('button', { name: t('sidechat.openSettings') });
    fireEvent.click(openBtn);

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith({ type: 'ui:openOptions' });
    });

    // Clicking again with a resolving request also works cleanly.
    fireEvent.click(openBtn);
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledTimes(2);
    });

    // Close button invokes onClose.
    fireEvent.click(screen.getByRole('button', { name: t('common.close') }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('SessionCopilot scope metadata, starter prompts, and composer input', () => {
  it('counts both filed and unfiled conversations in scope metadata', () => {
    seedDb({
      conversationFolders: { c1: 'f1' },
    });
    renderCopilot({
      conversations: [makeConversation('c1'), makeConversation('c2'), makeConversation('c3')],
    });

    expect(screen.getByText(t('copilot.scopeMeta', { total: 3, unfiled: 2 }))).toBeInTheDocument();
  });

  it('disables starter buttons when conversations is empty and sends starter prompt when clicked', () => {
    const empty = renderCopilot({ conversations: [] });
    const disabledStarters = document.querySelectorAll<HTMLButtonElement>('.ax-copilot__starter');
    expect(disabledStarters).toHaveLength(3);
    for (const button of disabledStarters) {
      expect(button).toBeDisabled();
    }
    empty.unmount();

    renderCopilot({
      conversations: [makeConversation('c1', 'TS Help'), makeConversation('c2', 'Recipes')],
      noteCounts: new Map([['c1', 2]]),
      bookmarkCounts: new Map([['c2', 3]]),
      activeConversationId: 'c1',
    });

    const starterText = t('copilot.starterOrganize');
    const starterBtn = screen.getByRole('button', { name: starterText });
    expect(starterBtn).not.toBeDisabled();
    fireEvent.click(starterBtn);

    expect(streamMock.start).toHaveBeenCalledTimes(1);
    expect(streamMock.start).toHaveBeenCalledWith({
      kind: 'sessionAgent',
      instruction: starterText,
      history: [],
      snapshot: {
        folders: [{ id: 'f1', name: 'Work', parentId: null, color: null }],
        conversations: [
          { id: 'c1', title: 'TS Help', folderId: null, noteCount: 2, bookmarkCount: 0 },
          { id: 'c2', title: 'Recipes', folderId: null, noteCount: 0, bookmarkCount: 3 },
        ],
        activeConversationId: 'c1',
        totalLoaded: 2,
      },
    });
    expect(screen.getByText(starterText)).toBeInTheDocument();
    expect(document.querySelector('.ax-copilot__empty')).toBeNull();
  });

  it('submits on Enter while ignoring Shift+Enter and IME composition', () => {
    renderCopilot();
    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;

    fireEvent.change(input, { target: { value: 'Group my coding chats' } });

    // Shift+Enter does not submit.
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(streamMock.start).not.toHaveBeenCalled();

    // IME composition Enter does not submit.
    const composingEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEvent, 'isComposing', { value: true });
    fireEvent(input, composingEvent);
    expect(streamMock.start).not.toHaveBeenCalled();

    // Plain Enter submits and clears the composer.
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(streamMock.start).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');
  });

  it('ignores blank submissions and submissions while streaming or applying', async () => {
    let resolveApply!: () => void;
    mockDispatch.mockImplementation(
      () =>
        new Promise<object>((resolve) => {
          resolveApply = () => resolve({});
        }),
    );

    renderCopilot();
    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;

    // Blank/whitespace-only Enter is ignored.
    fireEvent.change(input, { target: { value: '   \n\t  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(streamMock.start).not.toHaveBeenCalled();

    // Start a real submission -> now streaming.
    fireEvent.change(input, { target: { value: 'Organize' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    // Submitting via Enter while streaming is ignored.
    fireEvent.change(input, { target: { value: 'Second prompt while streaming' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    // Finish stream with a pending plan and start applying.
    act(() => {
      streamMock.set({
        text: 'Plan ready.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);
    expect(screen.getByText(t('copilot.applying'))).toBeInTheDocument();

    // Submitting via Enter while applying is ignored.
    fireEvent.change(input, { target: { value: 'Third prompt while applying' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    // Resolve apply cleanly before unmount.
    await act(async () => {
      resolveApply();
    });
    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__receipt')).not.toBeNull();
    });
  });
});

describe('SessionCopilot streaming, stop, error recovery, and clearThread', () => {
  it('renders stripped partial text during streaming and saves non-empty partial reply on Stop', () => {
    renderCopilot();
    submitPrompt('Organize chats');

    // Empty stream text renders thinking label.
    expect(screen.getByText(t('copilot.thinking'))).toBeInTheDocument();

    // Partial stream with agent tags renders stripped text.
    act(() => {
      streamMock.set({
        text: 'Grouping your work chats...\n<agent_actions>[{"type":"create_folder"',
        status: 'streaming',
        error: null,
      });
    });
    expect(screen.getByText('Grouping your work chats...')).toBeInTheDocument();

    // Stop cancels and saves the non-empty partial reply.
    fireEvent.click(screen.getByRole('button', { name: t('sidechat.stop') }));
    expect(streamMock.cancel).toHaveBeenCalledTimes(1);

    const assistantTurns = document.querySelectorAll('.ax-copilot__turn[data-role="assistant"]');
    expect(assistantTurns).toHaveLength(1);
    expect(assistantTurns[0]).toHaveTextContent('Grouping your work chats...');
  });

  it('cancels without adding an assistant message when Stop is clicked with empty partial text', () => {
    renderCopilot();
    submitPrompt('Organize chats');

    act(() => {
      streamMock.set({
        text: '<agent_actions>[{"type":"create_folder"',
        status: 'streaming',
        error: null,
      });
    });

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.stop') }));
    expect(streamMock.cancel).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.ax-copilot__turn[data-role="assistant"]')).toHaveLength(0);
  });

  it('renders stream error message (with fallback) and replays last request on Retry', () => {
    renderCopilot();
    submitPrompt('Sort my sessions');

    const firstRequest = streamMock.start.mock.calls[0]?.[0];

    act(() => {
      streamMock.set({
        text: '',
        status: 'error',
        error: { code: 'NETWORK', message: 'Upstream timeout' },
      });
    });

    expect(screen.getByText('Upstream timeout')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.retry') }));
    expect(streamMock.start).toHaveBeenCalledTimes(2);
    expect(streamMock.start).toHaveBeenLastCalledWith(firstRequest);

    // Null error object falls back to copilot.applyFailed.
    act(() => {
      streamMock.set({
        text: '',
        status: 'error',
        error: null,
      });
    });
    expect(screen.getByText(t('copilot.applyFailed'))).toBeInTheDocument();
  });

  it('cancels streaming, resets stream, clears messages, and restores empty state on Clear', async () => {
    renderCopilot();
    submitPrompt('Organize chats');

    act(() => {
      streamMock.set({
        text: 'Still working...',
        status: 'streaming',
        error: null,
      });
    });

    const clearBtn = screen.getByRole('button', { name: t('sidechat.clear') });
    fireEvent.click(clearBtn);

    expect(streamMock.cancel).toHaveBeenCalledTimes(1);
    expect(streamMock.reset).toHaveBeenCalled();
    expect(document.querySelectorAll('.ax-copilot__turn')).toHaveLength(0);
    expect(document.querySelector('.ax-copilot__empty')).not.toBeNull();
  });
});

describe('SessionCopilot plan summaries, previews, plain replies, and history slicing', () => {
  it('formats all plan summary counts and preview item variants including delete and unfile warnings', async () => {
    seedDb({
      folders: {
        f1: makeFolder('f1', 'Work', null, 100),
        f2: makeFolder('f2', 'Old', null, 200),
        f2child: makeFolder('f2child', 'Nested', 'f2', 210),
        f3: makeFolder('f3', 'Archive', null, 300),
        f4: makeFolder('f4', 'Temp', 'f1', 400),
        f5: makeFolder('f5', 'EmptyDel', null, 500),
        f6: makeFolder('f6', 'CascadeOnly', null, 600),
        f6child: makeFolder('f6child', 'SubOnly', 'f6', 610),
        f7: makeFolder('f7', 'CascadeReassign', null, 700),
        f7child: makeFolder('f7child', 'SubReassign', 'f7', 710),
        f8: makeFolder('f8', 'SingleUnfile', null, 800),
        f9: makeFolder('f9', 'SingleReassign', null, 900),
      },
      conversationFolders: {
        c1: 'f1',
        c2: 'f2',
        c3: 'f7',
        c4: 'f8',
        c5: 'f9',
      },
    });

    renderCopilot({
      conversations: [
        makeConversation('c1'),
        makeConversation('c2'),
        makeConversation('c3'),
        makeConversation('c4'),
        makeConversation('c5'),
        makeConversation('c6'),
        makeConversation('c7'),
      ],
    });

    submitPrompt('Reorganize everything');

    const actions = [
      { type: 'create_folder', name: 'Standalone' },
      { type: 'create_folder', name: 'WithChats', conversationIds: ['c6'] },
      { type: 'create_folder', name: 'NestedEmpty', parent: 'f1' },
      { type: 'create_folder', name: 'NestedWithChats', parent: 'f1', conversationIds: ['c7'] },
      { type: 'rename_folder', folder: 'f1', name: 'Work Renamed' },
      { type: 'recolor_folder', folder: 'f3', color: 'green' },
      { type: 'move_folder', folder: 'f4', parent: null },
      { type: 'move_folder', folder: 'f3', parent: 'f1' },
      { type: 'delete_folder', folder: 'f2' },
      { type: 'delete_folder', folder: 'f5' },
      { type: 'delete_folder', folder: 'f6' },
      { type: 'delete_folder', folder: 'f7', reassignTo: 'f1' },
      { type: 'delete_folder', folder: 'f8' },
      { type: 'delete_folder', folder: 'f9', reassignTo: 'f1' },
      { type: 'move_conversations', folder: 'f1', conversationIds: ['c6'] },
      { type: 'unfile_conversations', conversationIds: ['c1'] },
    ];

    // Empty cleanAnswer falls back to summary.
    act(() => {
      streamMock.set({
        text: `<agent_actions>${JSON.stringify(actions)}</agent_actions>`,
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan[data-status="pending"]')).not.toBeNull();
    });

    const summaryEl = document.querySelector('.ax-copilot__plan-summary')!;
    const summaryText = summaryEl.textContent ?? '';
    expect(summaryText).toContain('Created');
    expect(summaryText).toContain('Updated');
    expect(summaryText).toContain('Deleted');
    expect(summaryText).toContain('Moved');
    expect(summaryText).toContain('Unfiled');

    // Empty cleanAnswer fell back to summary in the assistant markdown block.
    expect(screen.getByTestId('markdown')).toHaveTextContent(summaryText);

    // Delete warning is displayed when foldersDeleted > 0.
    expect(screen.getByRole('alert')).toHaveTextContent(t('copilot.planWarningDelete'));

    // Preview list contains formatted items for all action variants.
    const listText = document.querySelector('.ax-copilot__plan-list')?.textContent ?? '';
    expect(listText).toContain(t('copilot.previewCreateFolder', { name: 'Standalone' }));
    expect(listText).toContain(
      t('copilot.previewCreateFolderWithChats', { name: 'WithChats', count: 1 }),
    );
    expect(listText).toContain(
      t('copilot.previewCreateFolderIn', { name: 'NestedEmpty', parent: 'Work' }),
    );
    expect(listText).toContain(
      t('copilot.previewCreateFolderInWithChats', {
        name: 'NestedWithChats',
        parent: 'Work',
        count: 1,
      }),
    );
    expect(listText).toContain(
      t('copilot.previewRenameFolder', { from: 'Work', to: 'Work Renamed' }),
    );
    expect(listText).toContain(t('copilot.previewRecolorFolder', { name: 'Archive' }));
    expect(listText).toContain(t('copilot.previewMoveFolderRoot', { name: 'Temp' }));
    expect(listText).toContain(
      t('copilot.previewMoveFolder', { name: 'Archive', parent: 'Work Renamed' }),
    );
    expect(listText).toContain(
      t('copilot.previewDeleteFolderCascadeUnfile', { name: 'Old', descendants: 1, chats: 1 }),
    );
    expect(listText).toContain(t('copilot.previewDeleteFolder', { name: 'EmptyDel' }));
    expect(listText).toContain(
      t('copilot.previewDeleteFolderCascade', { name: 'CascadeOnly', descendants: 1 }),
    );
    expect(listText).toContain(
      t('copilot.previewDeleteFolderCascadeReassign', {
        name: 'CascadeReassign',
        descendants: 1,
        chats: 1,
        target: 'Work Renamed',
      }),
    );
    expect(listText).toContain(
      t('copilot.previewDeleteFolderUnfile', { name: 'SingleUnfile', chats: 1 }),
    );
    expect(listText).toContain(
      t('copilot.previewDeleteFolderReassign', {
        name: 'SingleReassign',
        chats: 1,
        target: 'Work Renamed',
      }),
    );
    expect(listText).toContain(
      t('copilot.previewMoveConversations', { count: 1, folder: 'Work Renamed' }),
    );
    expect(listText).toContain(t('copilot.previewUnfileConversations', { count: 1 }));
  });

  it('shows unfile warning when plan unfiles conversations without deleting folders', async () => {
    seedDb({ conversationFolders: { c1: 'f1' } });
    renderCopilot();
    submitPrompt('Unfile chat 1');

    act(() => {
      streamMock.set({
        text: 'Will unfile c1.\n<agent_actions>[{"type":"unfile_conversations","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(t('copilot.planWarningUnfile'));
    });
  });

  it('renders plain assistant replies without pending plans or receipts', async () => {
    renderCopilot();
    submitPrompt('How many chats are unfiled?');

    act(() => {
      streamMock.set({
        text: 'You currently have 2 unfiled chats.',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('You currently have 2 unfiled chats.')).toBeInTheDocument();
    });
    expect(document.querySelector('.ax-copilot__plan')).toBeNull();
    expect(document.querySelector('.ax-copilot__receipt')).toBeNull();
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('slices conversation history to the last 6 messages when sending subsequent prompts', async () => {
    renderCopilot();

    for (let i = 1; i <= 4; i++) {
      submitPrompt(`User ${i}`);
      act(() => {
        streamMock.set({
          text: `Assistant ${i}`,
          status: 'done',
          error: null,
        });
      });
      await waitFor(() => {
        expect(screen.getByText(`Assistant ${i}`)).toBeInTheDocument();
      });
    }

    // Now there are 8 messages in the thread; sending a 5th should include only the last 6.
    submitPrompt('User 5');
    const fifthCall = streamMock.start.mock.calls[4]?.[0] as {
      history: { role: string; content: string }[];
    };
    expect(fifthCall.history).toEqual([
      { role: 'user', content: 'User 2' },
      { role: 'assistant', content: 'Assistant 2' },
      { role: 'user', content: 'User 3' },
      { role: 'assistant', content: 'Assistant 3' },
      { role: 'user', content: 'User 4' },
      { role: 'assistant', content: 'Assistant 4' },
    ]);
  });
});

describe('SessionCopilot toast undo and error paths', () => {
  it('restores organization state and marks receipt undone when runLatestUndo is invoked', async () => {
    renderCopilot();
    submitPrompt('Move c1 to Work');

    act(() => {
      streamMock.set({
        text: 'Moving c1.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__receipt[data-undone="false"]')).not.toBeNull();
      expect(useToastStore.getState().undoStack).toHaveLength(1);
    });

    await act(async () => {
      const ran = await runLatestUndo();
      expect(ran).toBe(true);
    });

    expect(mockDispatch).toHaveBeenCalledWith({
      kind: 'organization/restore',
      folders: useDbStore.getState().db.folders,
      conversationFolders: useDbStore.getState().db.conversationFolders,
    });
    expect(storageMap.has(getCopilotUndoStorageKey())).toBe(false);
    expect(document.querySelector('.ax-copilot__receipt[data-undone="true"]')).not.toBeNull();
    expect(document.querySelector('.ax-copilot__receipt-text')).toHaveTextContent(
      t('toast.restored'),
    );
  });

  it('displays error toast without corrupting state when batch/apply rejects', async () => {
    mockDispatch.mockRejectedValueOnce(new Error('Storage quota exceeded'));

    renderCopilot();
    submitPrompt('Move c1 to Work');

    act(() => {
      streamMock.set({
        text: 'Moving c1.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(useToastStore.getState().toast).toMatchObject({
        message: t('copilot.applyFailed'),
        tone: 'error',
      });
    });

    // Pending plan remains pending and no receipt or durable undo was created.
    expect(document.querySelector('.ax-copilot__plan[data-status="pending"]')).not.toBeNull();
    expect(document.querySelector('.ax-copilot__receipt')).toBeNull();
    expect(storageMap.has(getCopilotUndoStorageKey())).toBe(false);
  });

  it('displays error toast without marking receipt undone when receipt Undo rejects', async () => {
    renderCopilot();
    submitPrompt('Move c1 to Work');

    act(() => {
      streamMock.set({
        text: 'Moving c1.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__undo')).not.toBeNull();
    });

    mockDispatch.mockRejectedValueOnce(new Error('Restore failed'));
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__undo')!);

    await waitFor(() => {
      expect(useToastStore.getState().toast).toMatchObject({
        message: t('toast.undoFailed'),
        tone: 'error',
      });
    });

    expect(document.querySelector('.ax-copilot__receipt[data-undone="false"]')).not.toBeNull();
  });

  it('displays error toast when durable undo banner Undo rejects', async () => {
    storageMap.set(getCopilotUndoStorageKey(), {
      summary: 'Moved 1 chats',
      savedAt: Date.now(),
      folders: {},
      conversationFolders: {},
    });

    renderCopilot();

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__durable-undo-btn')).not.toBeNull();
    });

    mockDispatch.mockRejectedValueOnce(new Error('Durable restore failed'));
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__durable-undo-btn')!);

    await waitFor(() => {
      expect(useToastStore.getState().toast).toMatchObject({
        message: t('toast.undoFailed'),
        tone: 'error',
      });
    });
    expect(document.querySelector('.ax-copilot__durable-undo')).not.toBeNull();
  });
});
