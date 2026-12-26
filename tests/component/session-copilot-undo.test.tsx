import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { getCopilotUndoStorageKey, SessionCopilot } from '../../src/app/overlay/SessionCopilot';
import { createDefaultDb } from '../../src/data/defaults';
import { useDbStore } from '../../src/stores/db-store';
import { useToastStore } from '../../src/stores/toast-store';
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
    start: vi.fn(() => {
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

const mockDispatch = vi.hoisted(() => vi.fn(async () => ({})));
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
  request: vi.fn(async () => true),
}));

vi.mock('@/ui/Markdown', async () => {
  const React = await import('react');
  return {
    Markdown: ({ text }: { text: string }) => React.createElement('div', null, text),
  };
});

const conversation: ConversationSummary = {
  id: 'c1',
  title: 'Chat 1',
  createTime: null,
  updateTime: null,
  isArchived: false,
  isStarred: false,
  gizmoId: null,
};

function seedDb(): void {
  const db = createDefaultDb(1000);
  db.settings.ai.enabled = true;
  db.folders.f1 = {
    id: 'f1',
    name: 'Work',
    color: null,
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  streamMock.set({ text: '', status: 'idle', error: null });
  streamMock.start.mockClear();
  streamMock.cancel.mockClear();
  streamMock.reset.mockClear();
  mockDispatch.mockClear();
  storageMap.clear();
  seedDb();
});

function renderCopilot() {
  return render(
    <SessionCopilot
      conversations={[conversation]}
      noteCounts={new Map()}
      bookmarkCounts={new Map()}
      activeConversationId={null}
      onClose={vi.fn()}
    />,
  );
}

describe('SessionCopilot preview-before-apply and durable undo', () => {
  it('stages a pending plan without auto-committing, then commits on Apply and clears toast + storage on receipt Undo', async () => {
    renderCopilot();

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
    fireEvent.change(input, { target: { value: 'Organize my chats' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    act(() => {
      streamMock.set({
        text: 'Proposed plan.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    // Zero database commands run when stream finishes.
    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan[data-status="pending"]')).not.toBeNull();
    });
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(document.querySelector('.ax-copilot__undo')).toBeNull();
    expect(storageMap.has(getCopilotUndoStorageKey())).toBe(false);

    // Clicking Apply commits the batch, records durable undo, and shows receipt + undo toast.
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ kind: 'batch/apply' }));
      expect(document.querySelector('.ax-copilot__undo')).not.toBeNull();
      expect(useToastStore.getState().undoStack).toHaveLength(1);
      expect(storageMap.has(getCopilotUndoStorageKey())).toBe(true);
    });

    // Clicking receipt Undo restores state and clears both toast undo stack and durable storage.
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__undo')!);

    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'organization/restore' }),
      );
      expect(useToastStore.getState().undoStack).toHaveLength(0);
      expect(storageMap.has(getCopilotUndoStorageKey())).toBe(false);
    });
  });

  it('discards a staged plan without executing any database commands', async () => {
    renderCopilot();

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
    fireEvent.change(input, { target: { value: 'How many unfiled chats?' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);

    act(() => {
      streamMock.set({
        text: 'Unexpected delete.\n<agent_actions>[{"type":"delete_folder","folder":"f1"}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan[data-destructive="true"]')).not.toBeNull();
      expect(document.querySelector('.ax-copilot__plan-warning')).not.toBeNull();
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-discard')!);

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan[data-status="discarded"]')).not.toBeNull();
    });
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('re-compiles actions against latest db snapshot on Apply', async () => {
    renderCopilot();

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
    fireEvent.change(input, { target: { value: 'Move chat' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);

    act(() => {
      streamMock.set({
        text: 'Move chat.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });

    // Simulate the user manually moving c1 into f1 before clicking Apply.
    act(() => {
      const latest = structuredClone(useDbStore.getState().db);
      latest.conversationFolders.c1 = 'f1';
      useDbStore.setState({ db: latest });
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan[data-status="discarded"]')).not.toBeNull();
    });
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('loads durable undo on remount and clears storage when undone', async () => {
    const first = renderCopilot();

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
    fireEvent.change(input, { target: { value: 'Organize' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);

    act(() => {
      streamMock.set({
        text: 'Plan.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__plan-apply')).not.toBeNull();
    });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__plan-apply')!);

    await waitFor(() => {
      expect(storageMap.has(getCopilotUndoStorageKey())).toBe(true);
    });

    // Close overlay (unmount) and reopen (remount).
    first.unmount();
    streamMock.set({ text: '', status: 'idle', error: null });
    renderCopilot();

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__durable-undo')).not.toBeNull();
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__durable-undo-btn')!);

    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'organization/restore' }),
      );
      expect(document.querySelector('.ax-copilot__durable-undo')).toBeNull();
      expect(storageMap.has(getCopilotUndoStorageKey())).toBe(false);
    });
  });
});

describe('SessionCopilot initial focus', () => {
  it('focuses the composer textarea on mount when AI is enabled', () => {
    renderCopilot();

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('focuses the setup button on mount when AI is disabled', () => {
    const current = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...current,
        settings: {
          ...current.settings,
          ai: { ...current.settings.ai, enabled: false },
        },
      },
    });

    renderCopilot();

    const setupButton = document.querySelector<HTMLButtonElement>('.ax-copilot__setup button');
    expect(setupButton).not.toBeNull();
    expect(document.activeElement).toBe(setupButton);
  });
});
