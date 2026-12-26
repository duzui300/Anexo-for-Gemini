import { useCallback, useEffect, useRef, useState } from 'react';
import { Undo2, X } from 'lucide-react';
import { t } from '@/i18n';
import { runLatestUndo, useToastStore } from '@/stores/toast-store';
import { formatShortcut } from '@/ui/shortcuts';
import { isTrustedUserEvent } from '@/ui/trusted-events';
import { getDeepActiveElement } from '@/ui/use-dialog-focus';

function isEditableElement(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return node.closest('[contenteditable="true"], [role="textbox"]') !== null;
}

export function ToastHost() {
  const toast = useToastStore((state) => state.toast);
  const undoCount = useToastStore((state) => state.undoStack.length);
  const dismiss = useToastStore((state) => state.dismiss);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const paused = hovered || focused;

  useEffect(() => {
    setHovered(false);
    setFocused(false);
  }, [toast?.id]);

  const runAction = useCallback(async () => {
    const active = useToastStore.getState().toast;
    if (!active?.onAction || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    try {
      await active.onAction();
      dismiss(active.id);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [dismiss]);

  useEffect(() => {
    if (!toast || paused || running) return;
    const timer = window.setTimeout(() => dismiss(toast.id), toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [dismiss, paused, running, toast]);

  useEffect(() => {
    if (!(toast?.isUndo && toast.onAction) && undoCount === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.defaultPrevented || event.repeat || runningRef.current) return;
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'z') return;
      const deepActive = getDeepActiveElement();
      const target = event.composedPath()[0] ?? event.target;
      if (isEditableElement(deepActive) || isEditableElement(target)) return;
      const state = useToastStore.getState();
      if (!state.hasFreshUndo()) return;
      event.preventDefault();
      if (state.toast?.isUndo && state.toast.onAction) {
        void runAction();
      } else {
        runningRef.current = true;
        setRunning(true);
        void runLatestUndo().finally(() => {
          runningRef.current = false;
          setRunning(false);
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [runAction, toast, undoCount]);

  const undoShortcut = formatShortcut('⌘Z', 'Ctrl+Z');
  const toastEl = toast ? (
    <div
      key={toast.id}
      className="ax-toast"
      data-tone={toast.tone}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      <span className="ax-toast__message">{toast.message}</span>
      {toast.actionLabel && toast.onAction ? (
        <button
          type="button"
          className="ax-toast__action"
          disabled={running}
          onClick={() => void runAction()}
        >
          <Undo2 size={13} />
          <span>{toast.actionLabel}</span>
          {toast.isUndo ? <kbd className="ax-kbd ax-kbd--subtle">{undoShortcut}</kbd> : null}
        </button>
      ) : null}
      <button
        type="button"
        className="ax-icon-btn ax-toast__close"
        aria-label={t('common.close')}
        title={t('common.close')}
        onClick={() => dismiss(toast.id)}
      >
        <X size={13} />
      </button>
    </div>
  ) : null;

  return (
    <div className="ax-toast-host">
      <div aria-live="polite" aria-atomic="true">
        {toast?.tone !== 'error' ? toastEl : null}
      </div>
      <div aria-live="assertive" aria-atomic="true">
        {toast?.tone === 'error' ? toastEl : null}
      </div>
    </div>
  );
}
