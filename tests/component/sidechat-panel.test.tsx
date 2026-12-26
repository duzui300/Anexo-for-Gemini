import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { PageContextMessage } from '@/gemini/context';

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
    start: vi.fn((_req: unknown) => {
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

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-sidechat-1' as string | null,
  selectedText: '',
  getConversationContextForChat: vi.fn(async (_budget?: number): Promise<PageContextMessage[]> => [
    { role: 'user', content: 'Context question' },
    { role: 'assistant', content: 'Context answer' },
  ]),
  request: vi.fn(async (_msg: unknown) => true),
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

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/gemini/context', () => ({
  getConversationContextForChat: mocks.getConversationContextForChat,
  contextToText: (msgs: PageContextMessage[]) =>
    msgs.map((m) => `${m.role}: ${m.content}`).join('\n'),
  getSelectedText: () => mocks.selectedText,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

vi.mock('@/ui/Markdown', async () => {
  const React = await import('react');
  return {
    Markdown: ({ text }: { text: string }) => React.createElement('div', { className: 'md' }, text),
  };
});

import { SideChatPanel } from '@/app/rail/SideChatPanel';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useSideChatStore } from '@/stores/sidechat-store';

function seedAi(enabled: boolean): void {
  const db = createDefaultDb(1_000);
  db.settings.ai.enabled = enabled;
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  mocks.conversationId = 'conv-sidechat-1';
  mocks.selectedText = '';
  mocks.getConversationContextForChat.mockReset();
  mocks.getConversationContextForChat.mockResolvedValue([
    { role: 'user', content: 'Context question' },
    { role: 'assistant', content: 'Context answer' },
  ]);
  mocks.request.mockReset();
  mocks.request.mockResolvedValue(true);
  streamMock.set({ text: '', status: 'idle', error: null });
  streamMock.start.mockClear();
  streamMock.cancel.mockClear();
  streamMock.reset.mockClear();
  useSideChatStore.setState({ conversationId: 'conv-sidechat-1', messages: [] });
  seedAi(true);
});

afterEach(() => {
  cleanup();
  useSideChatStore.setState({ conversationId: null, messages: [] });
  vi.clearAllMocks();
});

describe('useSideChatStore', () => {
  it('adds messages, clears messages, and resets messages only when conversationId changes', () => {
    useSideChatStore.setState({ conversationId: 'c1', messages: [] });
    useSideChatStore.getState().add({ role: 'user', content: 'Hello' });
    expect(useSideChatStore.getState().messages).toEqual([{ role: 'user', content: 'Hello' }]);

    // Setting the same conversationId preserves messages
    useSideChatStore.getState().setConversationId('c1');
    expect(useSideChatStore.getState().messages).toHaveLength(1);

    // Changing conversationId resets messages
    useSideChatStore.getState().setConversationId('c2');
    expect(useSideChatStore.getState().conversationId).toBe('c2');
    expect(useSideChatStore.getState().messages).toEqual([]);

    useSideChatStore.getState().add({ role: 'assistant', content: 'Hi' });
    useSideChatStore.getState().clear();
    expect(useSideChatStore.getState().messages).toEqual([]);
  });
});

describe('SideChatPanel', () => {
  it('renders disabled AI prompt and triggers ui:openOptions when clicking Open settings', () => {
    seedAi(false);
    render(<SideChatPanel />);

    expect(screen.getByText(t('sidechat.configure'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('sidechat.openSettings') }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });
  });

  it('sends starter prompt, streams response, and commits assistant message on done', async () => {
    mocks.selectedText = 'Highlighted snippet';
    render(<SideChatPanel />);

    expect(screen.getByText(t('sidechat.empty'))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.starterSummary') }));

    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledWith({
        kind: 'sideChat',
        question: t('sidechat.starterSummary'),
        selection: 'Highlighted snippet',
        context: 'user: Context question\nassistant: Context answer',
        history: [],
      });
    });

    // Streaming partial text renders Markdown
    act(() => {
      streamMock.set({ text: 'Summary in progress...', status: 'streaming', error: null });
    });
    expect(screen.getByText('Summary in progress...')).toBeInTheDocument();

    // Completing stream commits assistant reply to store
    act(() => {
      streamMock.set({ text: 'Final concise summary.', status: 'done', error: null });
    });

    await waitFor(() => {
      expect(useSideChatStore.getState().messages).toEqual([
        { role: 'user', content: t('sidechat.starterSummary') },
        { role: 'assistant', content: 'Final concise summary.' },
      ]);
    });
  });

  it('stops streaming and saves non-empty partial text, and clears thread', async () => {
    render(<SideChatPanel />);

    const input = screen.getByLabelText(t('sidechat.placeholder'));
    fireEvent.change(input, { target: { value: 'Explain this architecture' } });

    // Shift+Enter and composing Enter do not send
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(mocks.getConversationContextForChat).not.toHaveBeenCalled();

    // Normal Enter sends
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      streamMock.set({ text: 'Partial explanation', status: 'streaming', error: null });
    });

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.stop') }));
    expect(streamMock.cancel).toHaveBeenCalledTimes(1);
    expect(useSideChatStore.getState().messages).toEqual([
      { role: 'user', content: 'Explain this architecture' },
      { role: 'assistant', content: 'Partial explanation' },
    ]);

    // Clear thread resets messages and stream and restores focus to the composer textarea
    const clearBtn = screen.getByRole('button', { name: t('sidechat.clear') });
    clearBtn.focus();
    fireEvent.click(clearBtn);
    expect(useSideChatStore.getState().messages).toEqual([]);
    expect(streamMock.reset).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: t('sidechat.clear') })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(input);
  });

  it('retries failed streams and shows Open settings for not_configured error', async () => {
    render(<SideChatPanel />);

    const input = screen.getByLabelText(t('sidechat.placeholder'));
    fireEvent.change(input, { target: { value: 'Check config' } });
    fireEvent.click(screen.getByRole('button', { name: t('sidechat.send') }));

    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      streamMock.set({
        text: '',
        status: 'error',
        error: { code: 'not_configured', message: 'API key missing' },
      });
    });

    expect(screen.getByText('API key missing')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.openSettings') }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.retry') }));
    expect(streamMock.start).toHaveBeenCalledTimes(2);
  });

  it('cancels stale context preparation on conversation change and surfaces prepare errors', async () => {
    let resolveContext!: (value: PageContextMessage[]) => void;
    mocks.getConversationContextForChat.mockImplementationOnce(
      () =>
        new Promise<PageContextMessage[]>((resolve) => {
          resolveContext = resolve;
        }),
    );

    const { rerender } = render(<SideChatPanel />);

    const input = screen.getByLabelText(t('sidechat.placeholder'));
    fireEvent.change(input, { target: { value: 'Slow context request' } });
    fireEvent.click(screen.getByRole('button', { name: t('sidechat.send') }));
    expect(screen.getByText(t('sidechat.thinking'))).toBeInTheDocument();

    // Switch conversation before context promise resolves
    mocks.conversationId = 'conv-sidechat-2';
    rerender(<SideChatPanel />);

    expect(useSideChatStore.getState().conversationId).toBe('conv-sidechat-2');
    expect(useSideChatStore.getState().messages).toEqual([]);

    // Resolving stale promise must NOT start a stream
    await act(async () => {
      resolveContext([{ role: 'user', content: 'Stale' }]);
    });
    expect(streamMock.start).not.toHaveBeenCalled();

    // Surface prepare error when context extraction rejects
    mocks.getConversationContextForChat.mockRejectedValueOnce(new Error('Context failed'));
    fireEvent.change(screen.getByLabelText(t('sidechat.placeholder')), {
      target: { value: 'Trigger error' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('sidechat.send') }));

    await waitFor(() => {
      expect(screen.getByText('Context failed')).toBeInTheDocument();
    });
  });
});
