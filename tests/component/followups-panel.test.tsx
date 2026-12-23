import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { Settings } from '@/data/schema';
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
  conversationId: 'conv-fu-1' as string | null,
  getConversationContextForChat: vi.fn(async (_budget?: number): Promise<PageContextMessage[]> => [
    { role: 'user', content: 'How does LRU caching work?' },
    { role: 'assistant', content: 'An LRU cache evicts the least recently used entry.' },
  ]),
  setComposerText: vi.fn(),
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

vi.mock('@/gemini/selectors', () => ({
  getConversationId: () => mocks.conversationId,
}));

vi.mock('@/gemini/context', () => ({
  getConversationContextForChat: mocks.getConversationContextForChat,
  contextToText: (msgs: PageContextMessage[]) =>
    msgs.map((m) => `${m.role}: ${m.content}`).join('\n'),
}));

vi.mock('@/gemini/composer', () => ({
  setComposerText: mocks.setComposerText,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

import { FollowupsPanel } from '@/app/rail/FollowupsPanel';
import { t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';

function seedFollowups(mode: Settings['features']['followUps'], aiEnabled = false): void {
  const db = createDefaultDb(1_000);
  db.settings.features.followUps = mode;
  db.settings.ai.enabled = aiEnabled;
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  mocks.conversationId = 'conv-fu-default';
  mocks.getConversationContextForChat.mockReset();
  mocks.getConversationContextForChat.mockResolvedValue([
    { role: 'user', content: 'Explain caching' },
    { role: 'assistant', content: 'Caching stores computed results for reuse.' },
  ]);
  mocks.setComposerText.mockClear();
  mocks.request.mockReset();
  mocks.request.mockResolvedValue(true);
  streamMock.set({ text: '', status: 'idle', error: null });
  streamMock.start.mockClear();
  streamMock.cancel.mockClear();
  streamMock.reset.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('FollowupsPanel', () => {
  it('renders disabled message when mode is off', () => {
    seedFollowups('off', false);
    render(<FollowupsPanel />);
    expect(screen.getByText(t('followups.off'))).toBeInTheDocument();
  });

  it('generates local heuristic follow-ups, inserts into composer, and handles empty assistant reply', async () => {
    mocks.conversationId = 'conv-fu-local';
    seedFollowups('heuristic', false);
    const { container } = render(<FollowupsPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));

    await waitFor(() => {
      expect(container.querySelectorAll('.ax-followups__item').length).toBeGreaterThan(0);
    });

    const firstSuggestion = container.querySelector<HTMLButtonElement>('.ax-followups__item')!;
    const text = firstSuggestion.textContent ?? '';
    fireEvent.click(firstSuggestion);
    expect(mocks.setComposerText).toHaveBeenCalledWith(text);

    // When no assistant message exists, shows empty notice
    mocks.getConversationContextForChat.mockResolvedValueOnce([
      { role: 'user', content: 'Only user message' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: t('followups.retry') }));

    await waitFor(() => {
      expect(screen.getByText(t('followups.empty'))).toBeInTheDocument();
    });
  });

  it('falls back to local suggestions with notice and settings button when mode is ai but AI is disabled', async () => {
    mocks.conversationId = 'conv-fu-ai-disabled';
    seedFollowups('ai', false);
    const { container } = render(<FollowupsPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));

    await waitFor(() => {
      expect(screen.getByText(t('followups.aiUnavailable'))).toBeInTheDocument();
      expect(container.querySelectorAll('.ax-followups__item').length).toBeGreaterThan(0);
    });
    expect(streamMock.start).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: t('sidechat.openSettings') }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });
  });

  it('streams AI follow-ups, caches them in the 50-entry LRU cache, and evicts oldest entry past limit', async () => {
    seedFollowups('ai', true);
    mocks.conversationId = 'conv-fu-lru-0';
    mocks.getConversationContextForChat.mockResolvedValue([
      { role: 'assistant', content: 'Unique answer for LRU entry 0' },
    ]);

    const { rerender } = render(<FollowupsPanel />);

    // First generate starts AI stream
    fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));
    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      streamMock.set({
        text: '{"items":["Ask about eviction policy?","Compare LFU vs LRU?"]}',
        status: 'done',
        error: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Ask about eviction policy?')).toBeInTheDocument();
      expect(screen.getByText(t('followups.ai'))).toBeInTheDocument();
    });

    // Generating again with the same key hits the cache without calling stream.start
    fireEvent.click(screen.getByRole('button', { name: t('followups.retry') }));
    await waitFor(() => {
      expect(screen.getByText('Ask about eviction policy?')).toBeInTheDocument();
    });
    expect(streamMock.start).toHaveBeenCalledTimes(1);

    // Fill 50 more distinct keys to evict conv-fu-lru-0 from the 50-entry LRU cache
    for (let i = 1; i <= 50; i += 1) {
      mocks.conversationId = `conv-fu-lru-${i}`;
      mocks.getConversationContextForChat.mockResolvedValue([
        { role: 'assistant', content: `Unique answer for LRU entry ${i}` },
      ]);
      rerender(<FollowupsPanel />);

      fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));
      await waitFor(() => {
        expect(streamMock.start).toHaveBeenCalledTimes(i + 1);
      });
      act(() => {
        streamMock.set({
          text: `{"items":["Suggestion for entry ${i}?"]}`,
          status: 'done',
          error: null,
        });
      });
      await waitFor(() => {
        expect(screen.getByText(`Suggestion for entry ${i}?`)).toBeInTheDocument();
      });
    }

    // Returning to conv-fu-lru-0 must miss the cache and call stream.start again
    mocks.conversationId = 'conv-fu-lru-0';
    mocks.getConversationContextForChat.mockResolvedValue([
      { role: 'assistant', content: 'Unique answer for LRU entry 0' },
    ]);
    rerender(<FollowupsPanel />);

    fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));
    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(52);
    });
  });

  it('falls back to heuristicFollowups on malformed AI output and on stream error', async () => {
    seedFollowups('ai', true);
    mocks.conversationId = 'conv-fu-fallback-parse';
    mocks.getConversationContextForChat.mockResolvedValue([
      { role: 'assistant', content: 'Here is a detailed TypeScript explanation with code.' },
    ]);

    const { container } = render(<FollowupsPanel />);

    // 1. Malformed AI reply triggers parseFollowups -> heuristicFollowups fallback
    fireEvent.click(screen.getByRole('button', { name: t('followups.suggest') }));
    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      streamMock.set({ text: '[]', status: 'done', error: null });
    });

    await waitFor(() => {
      expect(screen.getByText(t('followups.failed'))).toBeInTheDocument();
      expect(screen.getByText(t('followups.local'))).toBeInTheDocument();
      expect(container.querySelectorAll('.ax-followups__item').length).toBeGreaterThan(0);
    });

    // 2. Stream error triggers heuristicFollowups fallback with error message
    fireEvent.click(screen.getAllByRole('button', { name: t('followups.retry') })[0]!);
    await waitFor(() => {
      expect(streamMock.start).toHaveBeenCalledTimes(2);
    });

    act(() => {
      streamMock.set({
        text: '',
        status: 'error',
        error: { code: 'network', message: 'Upstream timeout' },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Upstream timeout')).toBeInTheDocument();
      expect(container.querySelectorAll('.ax-followups__item').length).toBeGreaterThan(0);
    });
  });
});
