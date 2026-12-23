import { useSyncExternalStore } from 'react';
import { vi } from 'vitest';
import type { AiSemanticRequest } from '@/ai/types';
import type { AiStreamState, AiStreamStatus } from '@/ai/use-ai-stream';

export interface AiStreamSnapshot {
  text: string;
  status: AiStreamStatus;
  error: { code: string; message: string } | null;
}

const IDLE_SNAPSHOT: AiStreamSnapshot = {
  text: '',
  status: 'idle',
  error: null,
};

export interface AiStreamController {
  getSnapshot: () => AiStreamSnapshot;
  set: (next: AiStreamSnapshot) => void;
  emitChunk: (text: string) => void;
  finish: (text: string) => void;
  fail: (code: string, message: string) => void;
  start: ReturnType<typeof vi.fn<(req: AiSemanticRequest) => void>>;
  cancel: ReturnType<typeof vi.fn<() => void>>;
  reset: ReturnType<typeof vi.fn<() => void>>;
  useAiStream: () => AiStreamState;
  resetAll: () => void;
}

export function createAiStreamController(): AiStreamController {
  let current: AiStreamSnapshot = { ...IDLE_SNAPSHOT };
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const set = (next: AiStreamSnapshot) => {
    current = next;
    emit();
  };

  const start = vi.fn<(req: AiSemanticRequest) => void>(() => {
    set({ text: '', status: 'streaming', error: null });
  });

  const cancel = vi.fn<() => void>(() => {
    set({
      text: '',
      status: current.status === 'streaming' ? 'idle' : current.status,
      error: null,
    });
  });

  const reset = vi.fn<() => void>(() => {
    set({ ...IDLE_SNAPSHOT });
  });

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => current;

  const useAiStream = (): AiStreamState => {
    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    return {
      ...snapshot,
      start,
      cancel,
      reset,
    };
  };

  const resetAll = () => {
    set({ ...IDLE_SNAPSHOT });
    start.mockClear();
    cancel.mockClear();
    reset.mockClear();
  };

  return {
    getSnapshot,
    set,
    emitChunk: (text: string) => set({ text, status: 'streaming', error: null }),
    finish: (text: string) => set({ text, status: 'done', error: null }),
    fail: (code: string, message: string) =>
      set({ text: current.text, status: 'error', error: { code, message } }),
    start,
    cancel,
    reset,
    useAiStream,
    resetAll,
  };
}

export const aiStreamController = createAiStreamController();

export function useAiStreamMock(): AiStreamState {
  return aiStreamController.useAiStream();
}
