import { create } from 'zustand';
import { t } from '@/i18n';

export type ToastTone = 'default' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => Promise<void> | void;
  isUndo?: boolean;
  durationMs: number;
}

interface UndoEntry {
  id: number;
  expiresAt: number;
  onUndo: () => Promise<void> | void;
}

interface ShowToastInput {
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => Promise<void> | void;
  isUndo?: boolean;
  durationMs?: number;
}

interface ToastState {
  toast: ToastItem | null;
  undoStack: UndoEntry[];
  show: (input: ShowToastInput) => number;
  dismiss: (id?: number) => void;
  pushUndo: (entry: UndoEntry) => void;
  takeUndo: (id?: number) => UndoEntry | null;
  hasFreshUndo: () => boolean;
}

const MAX_UNDO_ENTRIES = 5;
const UNDO_TTL_MS = 30_000;
let nextToastId = 1;

export const useToastStore = create<ToastState>((set, get) => ({
  toast: null,
  undoStack: [],
  show: (input) => {
    const id = nextToastId++;
    set({
      toast: {
        id,
        message: input.message,
        tone: input.tone ?? 'default',
        actionLabel: input.actionLabel,
        onAction: input.onAction,
        isUndo: input.isUndo,
        durationMs: input.durationMs ?? 5500,
      },
    });
    return id;
  },
  dismiss: (id) =>
    set((state) => {
      if (!state.toast) return state;
      if (id !== undefined && state.toast.id !== id) return state;
      return { toast: null };
    }),
  pushUndo: (entry) =>
    set((state) => {
      const now = Date.now();
      const fresh = state.undoStack.filter((item) => item.expiresAt > now);
      return { undoStack: [...fresh.slice(-(MAX_UNDO_ENTRIES - 1)), entry] };
    }),
  takeUndo: (id) => {
    const now = Date.now();
    const fresh = get().undoStack.filter((item) => item.expiresAt > now);
    if (fresh.length === 0) {
      if (get().undoStack.length > 0) set({ undoStack: [] });
      return null;
    }
    const index =
      id !== undefined ? fresh.findIndex((item) => item.id === id) : fresh.length - 1;
    if (index === -1) {
      set({ undoStack: fresh });
      return null;
    }
    const entry = fresh[index]!;
    const remaining = [...fresh.slice(0, index), ...fresh.slice(index + 1)];
    set({ undoStack: remaining });
    return entry;
  },
  hasFreshUndo: () => {
    const now = Date.now();
    const stack = get().undoStack;
    const fresh = stack.filter((item) => item.expiresAt > now);
    if (fresh.length !== stack.length) {
      set({ undoStack: fresh });
    }
    return fresh.length > 0;
  },
}));

export function showToast(input: ShowToastInput): number {
  return useToastStore.getState().show(input);
}

export async function runLatestUndo(targetId?: number): Promise<boolean> {
  const entry = useToastStore.getState().takeUndo(targetId);
  if (!entry) return false;
  const currentBefore = useToastStore.getState().toast?.id;
  try {
    await entry.onUndo();
    const currentAfter = useToastStore.getState().toast?.id;
    if (currentAfter === entry.id || currentAfter === currentBefore || currentAfter === undefined) {
      showToast({ message: t('toast.restored'), tone: 'success', durationMs: 2200 });
    }
    return true;
  } catch {
    showToast({ message: t('toast.undoFailed'), tone: 'error', durationMs: 3600 });
    return false;
  }
}

export function showUndoToast(message: string, onUndo: () => Promise<void> | void): number {
  let toastId = 0;
  toastId = useToastStore.getState().show({
    message,
    actionLabel: t('toast.undo'),
    isUndo: true,
    onAction: async () => {
      await runLatestUndo(toastId);
    },
    durationMs: 6000,
  });
  useToastStore.getState().pushUndo({
    id: toastId,
    expiresAt: Date.now() + UNDO_TTL_MS,
    onUndo,
  });
  return toastId;
}
