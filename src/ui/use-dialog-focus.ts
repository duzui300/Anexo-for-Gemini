import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { getSurfaceShadowRoot } from '@/app/surface-host';
import { isTrustedUserEvent } from './trusted-events';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'iframe',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
].join(', ');

export interface FocusLayerHandle {
  skipNextRestore: () => void;
  handoffToNextLayer: (overrideTarget?: HTMLElement | null) => void;
}

export interface FocusLayerOptions {
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  active?: boolean;
  trapFocus?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusTo?: RefObject<HTMLElement | null>;
  fallbackReturnFocusTo?: RefObject<HTMLElement | null>;
  onEscape?: () => boolean;
}

interface FocusLayerEntry {
  containerRef: RefObject<HTMLElement | null>;
  trapFocus: boolean;
  closeRef: RefObject<() => void>;
  escapeRef: RefObject<(() => boolean) | undefined>;
  returnTarget: HTMLElement | null;
  skipRestore: boolean;
}

const layers: FocusLayerEntry[] = [];
let pendingReturnTarget: HTMLElement | null = null;
let listenersAttached = false;
let redirectingFocus = false;
let focusInQueued = false;

export function getDeepActiveElement(): HTMLElement | null {
  let active: Element | null = document.activeElement;
  while (active instanceof HTMLElement) {
    const shadow = getSurfaceShadowRoot(active) ?? active.shadowRoot;
    if (!shadow?.activeElement) break;
    active = shadow.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

function getParentAcrossShadow(node: Node): HTMLElement | null {
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof HTMLElement) {
    return root.host;
  }
  return null;
}

function isNodeInside(container: Node, node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (current === container) return true;
    if (current.parentNode) {
      current = current.parentNode;
    } else if (current instanceof ShadowRoot) {
      current = current.host;
    } else {
      return false;
    }
  }
  return false;
}

function isElementDisabled(element: HTMLElement): boolean {
  if (element.hasAttribute('disabled')) return true;
  if ('disabled' in element && (element as HTMLButtonElement).disabled) return true;
  return element.closest('fieldset:disabled') !== null;
}

function isInertOrHidden(element: HTMLElement): boolean {
  if (element instanceof HTMLInputElement && element.type === 'hidden') return true;

  const ownStyle = window.getComputedStyle(element);
  if (
    ownStyle.display === 'none' ||
    ownStyle.visibility === 'hidden' ||
    ownStyle.visibility === 'collapse'
  ) {
    return true;
  }

  let current: HTMLElement | null = element;
  while (current) {
    if (current.hidden || current.hasAttribute('hidden')) return true;
    if (
      current.hasAttribute('inert') ||
      ('inert' in current && (current as HTMLElement & { inert?: boolean }).inert === true)
    ) {
      return true;
    }
    if (current !== element && window.getComputedStyle(current).display === 'none') {
      return true;
    }
    current = getParentAcrossShadow(current);
  }
  return false;
}

function isTabbableElement(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (isElementDisabled(element)) return false;

  const tabIndexAttr = element.getAttribute('tabindex');
  if (tabIndexAttr !== null) {
    const parsed = Number.parseInt(tabIndexAttr, 10);
    if (Number.isNaN(parsed) || parsed < 0) return false;
  }
  if (element.tabIndex < 0) return false;

  return !isInertOrHidden(element);
}

export function isValidReturnTarget(element: HTMLElement | null): element is HTMLElement {
  if (!element || !element.isConnected || typeof element.focus !== 'function') return false;
  if (isElementDisabled(element)) return false;
  return !isInertOrHidden(element);
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isTabbableElement,
  );
}

/**
 * Records a live, non-inert return target for the next focus layer that mounts
 * (for example, when closing the organizer drawer to open Quick Switch or the
 * Session Board from a header button).
 */
export function handoffFocusToNextLayer(target: HTMLElement | null): void {
  pendingReturnTarget = target;
}

/**
 * Returns true when at least one focus-trapping modal layer is currently mounted.
 */
export function hasActiveModalLayer(): boolean {
  return layers.some((layer) => layer.trapFocus);
}

function topLayer(): FocusLayerEntry | undefined {
  return layers[layers.length - 1];
}

function enforceTopModalFocus(): void {
  focusInQueued = false;
  if (redirectingFocus) return;
  const top = topLayer();
  if (!top || !top.trapFocus || top.skipRestore) return;

  const container = top.containerRef.current;
  if (!container || !container.isConnected) return;

  const active = getDeepActiveElement();
  if (!active) return;
  if (isNodeInside(container, active)) return;
  if (active.closest('[role="menu"]')) return;

  const focusable = getFocusableElements(container);
  const destination = focusable[0] ?? (container.tabIndex >= 0 ? container : null);
  if (!destination) return;

  redirectingFocus = true;
  try {
    destination.focus();
  } finally {
    redirectingFocus = false;
  }
}

function handleFocusIn(event: FocusEvent): void {
  if (redirectingFocus) return;
  const top = topLayer();
  if (!top || !top.trapFocus || top.skipRestore) return;

  const container = top.containerRef.current;
  if (!container || !container.isConnected) return;

  const target =
    getDeepActiveElement() ?? (event.target instanceof HTMLElement ? event.target : null);
  if (!target) return;
  if (isNodeInside(container, target)) return;
  if (target.closest('[role="menu"]')) return;

  if (!focusInQueued) {
    focusInQueued = true;
    queueMicrotask(enforceTopModalFocus);
  }
}

function handleCaptureKeyDown(event: KeyboardEvent): void {
  if (!isTrustedUserEvent(event)) return;
  if (event.isComposing) return;
  const top = topLayer();
  if (!top || !top.trapFocus) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (top.escapeRef.current?.()) return;
    top.closeRef.current();
    return;
  }

  if (event.key !== 'Tab') return;

  const active = getDeepActiveElement();
  if (active?.closest('[role="menu"]')) return;

  const container = top.containerRef.current;
  if (!container) return;

  const focusable = getFocusableElements(container);
  if (focusable.length === 0) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }

  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;

  if (!active || !isNodeInside(container, active) || !focusable.includes(active)) {
    event.preventDefault();
    event.stopPropagation();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    event.stopPropagation();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    event.stopPropagation();
    first.focus();
  }
}

function handleBubbleKeyDown(event: KeyboardEvent): void {
  if (!isTrustedUserEvent(event)) return;
  if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') return;
  const top = topLayer();
  if (!top || top.trapFocus) return;

  event.preventDefault();
  event.stopPropagation();
  if (top.escapeRef.current?.()) return;
  top.closeRef.current();
}

function syncListeners(): void {
  if (layers.length > 0 && !listenersAttached) {
    window.addEventListener('keydown', handleCaptureKeyDown, true);
    window.addEventListener('keydown', handleBubbleKeyDown, false);
    document.addEventListener('focusin', handleFocusIn, true);
    listenersAttached = true;
  } else if (layers.length === 0 && listenersAttached) {
    window.removeEventListener('keydown', handleCaptureKeyDown, true);
    window.removeEventListener('keydown', handleBubbleKeyDown, false);
    document.removeEventListener('focusin', handleFocusIn, true);
    listenersAttached = false;
  }
}

/**
 * Shared focus-layer hook for modal dialogs and non-trapping dismissible
 * surfaces (such as the organizer drawer) across Shadow DOM roots.
 */
export function useFocusLayer({
  containerRef,
  onClose,
  active = true,
  trapFocus = true,
  initialFocusRef,
  returnFocusTo,
  fallbackReturnFocusTo,
  onEscape,
}: FocusLayerOptions): FocusLayerHandle {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  const returnFocusToRef = useRef(returnFocusTo);
  returnFocusToRef.current = returnFocusTo;
  const fallbackReturnFocusToRef = useRef(fallbackReturnFocusTo);
  fallbackReturnFocusToRef.current = fallbackReturnFocusTo;
  const skipRestoreRef = useRef(false);
  const activeEntryRef = useRef<FocusLayerEntry | null>(null);
  const resolvedReturnTargetRef = useRef<HTMLElement | null>(null);

  const handle = useMemo<FocusLayerHandle>(
    () => ({
      skipNextRestore: () => {
        skipRestoreRef.current = true;
        if (activeEntryRef.current) {
          activeEntryRef.current.skipRestore = true;
        }
      },
      handoffToNextLayer: (overrideTarget?: HTMLElement | null) => {
        skipRestoreRef.current = true;
        if (activeEntryRef.current) {
          activeEntryRef.current.skipRestore = true;
        }
        const target =
          overrideTarget !== undefined
            ? overrideTarget
            : (activeEntryRef.current?.returnTarget ?? resolvedReturnTargetRef.current);
        handoffFocusToNextLayer(target);
      },
    }),
    [],
  );

  useEffect(() => {
    if (!active) return;

    skipRestoreRef.current = false;

    const handoffTarget = pendingReturnTarget;
    pendingReturnTarget = null;
    const wasHandedOff = isValidReturnTarget(handoffTarget);
    const capturedTarget = wasHandedOff ? handoffTarget : getDeepActiveElement();
    const explicitOnMount = returnFocusToRef.current?.current ?? null;
    const fallbackOnMount = fallbackReturnFocusToRef.current?.current ?? null;
    const resolvedReturnTarget = wasHandedOff
      ? capturedTarget
      : isValidReturnTarget(explicitOnMount)
        ? explicitOnMount
        : isValidReturnTarget(capturedTarget)
          ? capturedTarget
          : isValidReturnTarget(fallbackOnMount)
            ? fallbackOnMount
            : capturedTarget;
    resolvedReturnTargetRef.current = resolvedReturnTarget;

    const entry: FocusLayerEntry = {
      containerRef,
      trapFocus,
      closeRef,
      escapeRef,
      returnTarget: resolvedReturnTarget,
      skipRestore: false,
    };
    activeEntryRef.current = entry;
    layers.push(entry);
    syncListeners();

    const initial = initialFocusRef?.current ?? null;
    if (isValidReturnTarget(initial)) {
      initial.focus();
    } else if (containerRef.current) {
      getFocusableElements(containerRef.current)[0]?.focus();
    }

    return () => {
      if (activeEntryRef.current === entry) {
        activeEntryRef.current = null;
      }
      const index = layers.lastIndexOf(entry);
      if (index !== -1) layers.splice(index, 1);
      syncListeners();

      if (skipRestoreRef.current) {
        skipRestoreRef.current = false;
        return;
      }

      if (wasHandedOff && isValidReturnTarget(capturedTarget)) {
        capturedTarget.focus();
        return;
      }
      const explicit = returnFocusToRef.current?.current ?? null;
      if (isValidReturnTarget(explicit)) {
        explicit.focus();
        return;
      }
      if (isValidReturnTarget(capturedTarget)) {
        capturedTarget.focus();
        return;
      }
      const fallback = fallbackReturnFocusToRef.current?.current ?? null;
      if (isValidReturnTarget(fallback)) {
        fallback.focus();
      }
    };
  }, [active, containerRef, initialFocusRef, trapFocus]);

  return handle;
}

/**
 * Modal dialog behavior shared by Command Center, Session Board, Optimizer,
 * Prompt Palette, and Quick Switch: focus the chosen control on mount, keep
 * Tab inside the dialog, close only the topmost layer on Escape, and restore
 * the previously focused element on unmount unless focus was handed off.
 *
 * `onEscape` can consume Escape for an open popover inside the dialog. It
 * returns true when it handled the key, so the dialog stays open.
 */
export function useDialogFocus(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
  onEscape?: () => boolean,
): FocusLayerHandle {
  return useFocusLayer({
    containerRef: dialogRef,
    onClose,
    initialFocusRef,
    onEscape,
    trapFocus: true,
    active: true,
  });
}
