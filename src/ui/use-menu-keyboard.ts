import { useEffect, useRef, type RefObject } from 'react';
import { isTrustedUserEvent } from './trusted-events';
import { getDeepActiveElement, isValidReturnTarget } from './use-dialog-focus';

export interface UseMenuKeyboardOptions {
  menuRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  filterInputRef?: RefObject<HTMLInputElement | null>;
  returnFocusTo?: RefObject<HTMLElement | null>;
  openKey?: string | number | null;
  onFilterEnter?: () => void;
}

export function getEnabledMenuItems(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (element) => element.getAttribute('aria-disabled') !== 'true' && isValidReturnTarget(element),
  );
}

/**
 * Shared keyboard navigation and focus management hook for context menus
 * across sidebar and overlay Shadow DOM roots.
 */
export function useMenuKeyboard({
  menuRef,
  open,
  onClose,
  initialFocusRef,
  filterInputRef,
  returnFocusTo,
  openKey,
  onFilterEnter,
}: UseMenuKeyboardOptions): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const initialFocusRefHolder = useRef(initialFocusRef);
  initialFocusRefHolder.current = initialFocusRef;
  const filterInputRefHolder = useRef(filterInputRef);
  filterInputRefHolder.current = filterInputRef;
  const returnFocusToRef = useRef(returnFocusTo);
  returnFocusToRef.current = returnFocusTo;
  const filterEnterRef = useRef(onFilterEnter);
  filterEnterRef.current = onFilterEnter;

  useEffect(() => {
    if (!open) return;

    const menu = menuRef.current;
    if (!menu) return;

    const initial = initialFocusRefHolder.current?.current ?? null;
    if (isValidReturnTarget(initial)) {
      initial.focus();
    } else {
      getEnabledMenuItems(menu)[0]?.focus();
    }
  }, [menuRef, open, openKey]);

  useEffect(() => {
    if (!open) return;

    const closeAndRestoreFocus = () => {
      const target = returnFocusToRef.current?.current ?? null;
      closeRef.current();
      if (isValidReturnTarget(target)) {
        target.focus();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.isComposing) return;
      const menu = menuRef.current;
      if (!menu) return;

      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        return;
      }

      if (event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        return;
      }

      const active = getDeepActiveElement();
      const filterInput = filterInputRefHolder.current?.current ?? null;
      const inFilter = filterInput !== null && active === filterInput;
      const items = getEnabledMenuItems(menu);

      if (inFilter && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        if (filterEnterRef.current) {
          filterEnterRef.current();
        } else {
          items[0]?.click();
        }
        return;
      }

      if (items.length === 0) return;

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        if (inFilter) {
          items[0]?.focus();
          return;
        }
        const currentIndex = active ? items.indexOf(active) : -1;
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % items.length;
        items[nextIndex]?.focus();
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (inFilter) {
          items[items.length - 1]?.focus();
          return;
        }
        const currentIndex = active ? items.indexOf(active) : -1;
        const nextIndex =
          currentIndex === -1 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
        items[nextIndex]?.focus();
        return;
      }

      if (inFilter) return;

      if (event.key === 'Home') {
        event.preventDefault();
        event.stopPropagation();
        items[0]?.focus();
        return;
      }

      if (event.key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        items[items.length - 1]?.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuRef, open]);
}
