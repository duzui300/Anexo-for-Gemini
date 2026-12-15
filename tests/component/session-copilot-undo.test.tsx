import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { SessionCopilot } from '../../src/app/overlay/SessionCopilot';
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

beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
});

beforeEach(() => {
  streamMock.set({ text: '', status: 'idle', error: null });
  streamMock.start.mockClear();
  streamMock.cancel.mockClear();
  streamMock.reset.mockClear();
  mockDispatch.mockClear();
  useToastStore.setState({ toast: null, undoStack: [] });
  seedDb();
});

afterEach(() => {
  cleanup();
});

describe('SessionCopilot receipt undo', () => {
  it('removes the matching toast undo entry when the receipt Undo button is used', async () => {
    render(
      <SessionCopilot
        conversations={[conversation]}
        noteCounts={new Map()}
        bookmarkCounts={new Map()}
        activeConversationId={null}
        onClose={vi.fn()}
      />,
    );

    const input = document.querySelector<HTMLTextAreaElement>('.ax-copilot__input')!;
    fireEvent.change(input, { target: { value: 'Organize my chats' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__send')!);
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    act(() => {
      streamMock.set({
        text: 'Organizing.\n<agent_actions>[{"type":"move_conversations","folder":"f1","conversationIds":["c1"]}]</agent_actions>',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ax-copilot__undo')).not.toBeNull();
      expect(useToastStore.getState().undoStack).toHaveLength(1);
    });

    fireEvent.click(document.querySelector<HTMLButtonElement>('.ax-copilot__undo')!);

    await waitFor(() => {
      expect(useToastStore.getState().undoStack).toHaveLength(0);
    });
  });
});
