import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runLatestUndo,
  showToast,
  showUndoToast,
  useToastStore,
} from '../../src/stores/toast-store';

describe('toast-store', () => {
  beforeEach(() => {
    useToastStore.setState({ toast: null, undoStack: [] });
  });

  it('shows and dismisses toasts by id', () => {
    const id = showToast({ message: 'Saved', tone: 'success' });
    expect(useToastStore.getState().toast?.message).toBe('Saved');
    expect(useToastStore.getState().toast?.tone).toBe('success');

    useToastStore.getState().dismiss(id + 1);
    expect(useToastStore.getState().toast?.id).toBe(id);

    useToastStore.getState().dismiss(id);
    expect(useToastStore.getState().toast).toBeNull();
  });

  it('runs undo callback and replaces toast with restored confirmation', async () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    showUndoToast('Deleted item.', undo);

    const active = useToastStore.getState().toast;
    expect(active?.actionLabel).toBeTruthy();
    await active?.onAction?.();

    expect(undo).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toast?.tone).toBe('success');
  });

  it('preserves undo stack when an info toast replaces the visible banner', async () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    showUndoToast('Deleted folder.', undo);
    showToast({ message: 'Link copied.', tone: 'success' });

    expect(useToastStore.getState().toast?.message).toBe('Link copied.');
    const restored = await runLatestUndo();
    expect(restored).toBe(true);
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite a newer undo toast when a prior undo finishes', async () => {
    let resolveFirst!: () => void;
    const firstUndo = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const secondUndo = vi.fn().mockResolvedValue(undefined);

    showUndoToast('Deleted A.', firstUndo);
    const firstAction = useToastStore.getState().toast?.onAction;
    const inFlight = firstAction?.();

    showUndoToast('Deleted B.', secondUndo);
    resolveFirst();
    await inFlight;

    expect(useToastStore.getState().toast?.message).toBe('Deleted B.');
  });

  it('shows an error toast when undo fails', async () => {
    const undo = vi.fn().mockRejectedValue(new Error('boom'));
    showUndoToast('Deleted item.', undo);

    await useToastStore.getState().toast?.onAction?.();
    expect(useToastStore.getState().toast?.tone).toBe('error');
  });

  it('prunes expired undo entries via hasFreshUndo and marks undo toasts', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
      showUndoToast('Deleted item.', vi.fn());
      expect(useToastStore.getState().toast?.isUndo).toBe(true);
      expect(useToastStore.getState().hasFreshUndo()).toBe(true);

      vi.advanceTimersByTime(31_000);
      expect(useToastStore.getState().hasFreshUndo()).toBe(false);
      expect(useToastStore.getState().undoStack).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
