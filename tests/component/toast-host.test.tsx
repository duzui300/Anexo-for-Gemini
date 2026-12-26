import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastHost } from '@/app/overlay/ToastHost';
import { registerShadowRoot, unregisterShadowRoot } from '@/app/surface-host';
import { showToast, showUndoToast, useToastStore } from '@/stores/toast-store';
import {
  dispatchTrustedKeyDown,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

beforeEach(() => {
  vi.useFakeTimers();
  seedOverlayDb();
});

afterEach(() => {
  vi.useRealTimers();
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('ToastHost', () => {
  it('auto-dismisses after durationMs and supports manual close', () => {
    render(<ToastHost />);

    act(() => {
      showToast({ message: 'Saved locally', durationMs: 3000 });
    });
    expect(screen.getByText('Saved locally')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByText('Saved locally')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Saved locally')).not.toBeInTheDocument();

    act(() => {
      showToast({ message: 'Manual close me', durationMs: 5000 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Manual close me')).not.toBeInTheDocument();
  });

  it('pauses auto-dismiss on mouse hover and keyboard focus, resuming when left', () => {
    render(<ToastHost />);

    act(() => {
      showToast({ message: 'Hoverable toast', durationMs: 2000 });
    });
    const toastEl = document.querySelector<HTMLElement>('.ax-toast')!;

    fireEvent.mouseEnter(toastEl);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    fireEvent.mouseLeave(toastEl);
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    fireEvent.focus(closeBtn);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    fireEvent.blur(closeBtn, { relatedTarget: null });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText('Hoverable toast')).not.toBeInTheDocument();
  });

  it('guards async runAction against re-entrancy and dismisses on completion', async () => {
    let resolveAction: () => void = () => {};
    const onAction = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAction = resolve;
        }),
    );

    render(<ToastHost />);
    act(() => {
      showToast({
        message: 'Folder moved',
        actionLabel: 'Revert',
        onAction,
        durationMs: 2000,
      });
    });

    const actionButton = screen.getByRole('button', { name: 'Revert' });
    fireEvent.click(actionButton);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(actionButton).toBeDisabled();

    // Auto-dismiss timer is paused while running and second click is ignored.
    fireEvent.click(actionButton);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Folder moved')).toBeInTheDocument();

    await act(async () => {
      resolveAction();
      await Promise.resolve();
    });
    expect(screen.queryByText('Folder moved')).not.toBeInTheDocument();
  });

  it('triggers global Cmd/Ctrl+Z undo outside editable elements and supports stack fallback after dismiss', async () => {
    const onUndo = vi.fn(async () => undefined);
    render(<ToastHost />);

    act(() => {
      showUndoToast('Deleted folder', onUndo);
    });

    // Ignored inside editable elements (input, textarea, contenteditable, role=textbox).
    const input = document.createElement('input');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');
    document.body.append(input, editable, textbox);

    for (const target of [input, editable, textbox]) {
      const event = dispatchTrustedKeyDown(target, {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onUndo).not.toHaveBeenCalled();

    // Shift+Ctrl+Z is ignored.
    dispatchTrustedKeyDown(window, {
      key: 'z',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(onUndo).not.toHaveBeenCalled();

    // Cmd+Z outside editable elements runs active undo toast action.
    const undoEvent = dispatchTrustedKeyDown(window, {
      key: 'z',
      metaKey: true,
      cancelable: true,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(undoEvent.defaultPrevented).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);

    // Dismissing an undo toast still allows Ctrl+Z to pop from undoStack.
    const stackUndo = vi.fn(async () => undefined);
    act(() => {
      showUndoToast('Removed bookmark', stackUndo);
      useToastStore.getState().dismiss();
    });
    expect(screen.queryByText('Removed bookmark')).not.toBeInTheDocument();

    const stackEvent = dispatchTrustedKeyDown(window, {
      key: 'z',
      ctrlKey: true,
      cancelable: true,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(stackEvent.defaultPrevented).toBe(true);
    expect(stackUndo).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Restored.')).toBeInTheDocument();

    input.remove();
    editable.remove();
    textbox.remove();
  });

  it('routes non-error toasts to polite live region and error toasts to assertive live region', () => {
    render(<ToastHost />);

    const polite = document.querySelector<HTMLElement>('[aria-live="polite"]')!;
    const assertive = document.querySelector<HTMLElement>('[aria-live="assertive"]')!;

    act(() => {
      showToast({ message: 'Exported Markdown.', tone: 'success' });
    });
    expect(polite).toHaveTextContent('Exported Markdown.');
    expect(assertive).toBeEmptyDOMElement();

    act(() => {
      showToast({ message: 'Could not undo that action.', tone: 'error' });
    });
    expect(polite).toBeEmptyDOMElement();
    expect(assertive).toHaveTextContent('Could not undo that action.');
  });

  it('ignores Cmd/Ctrl+Z undo when focus is inside an input in a registered closed ShadowRoot', () => {
    const onUndo = vi.fn(async () => undefined);
    render(<ToastHost />);

    act(() => {
      showUndoToast('Deleted folder', onUndo);
    });

    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    registerShadowRoot(host, shadow);
    const input = document.createElement('input');
    shadow.append(input);
    input.focus();

    const event = dispatchTrustedKeyDown(input, {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      composed: true,
    });

    expect(event.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    unregisterShadowRoot(host);
    host.remove();
  });

  it('rejects untrusted synthetic Cmd/Ctrl+Z keydown events without preventing default', async () => {
    const onUndo = vi.fn(async () => undefined);
    render(<ToastHost />);

    act(() => {
      showUndoToast('Deleted folder', onUndo);
    });

    const untrustedEvent = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(untrustedEvent);
      await Promise.resolve();
    });

    expect(untrustedEvent.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();
  });
});
