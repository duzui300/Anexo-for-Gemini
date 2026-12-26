import { createRequire } from 'node:module';
import path from 'node:path';
import { act, fireEvent } from '@testing-library/react';

interface JsdomEventImpl {
  isTrusted: boolean;
}

interface JsdomTargetImpl {
  _dispatch: (eventImpl: JsdomEventImpl) => boolean;
}

interface JsdomIdlUtils {
  tryImplForWrapper: (wrapper: unknown) => unknown;
}

let cachedJsdomUtils: JsdomIdlUtils | null | undefined;

function getJsdomUtils(): JsdomIdlUtils | null {
  if (cachedJsdomUtils !== undefined) return cachedJsdomUtils;
  try {
    const req = createRequire(import.meta.url);
    const jsdomPkgPath = req.resolve('jsdom/package.json');
    cachedJsdomUtils = req(
      path.join(path.dirname(jsdomPkgPath), 'lib/generated/idl/utils.js'),
    ) as JsdomIdlUtils;
  } catch {
    cachedJsdomUtils = null;
  }
  return cachedJsdomUtils;
}

/**
 * Marks a jsdom Event instance as trusted (`isTrusted: true`).
 *
 * In jsdom 30+, `Event.prototype` defines `isTrusted` as a non-configurable
 * `[LegacyUnforgeable]` getter backed by jsdom's internal event impl. We set
 * `isTrusted = true` on that impl when available, falling back to
 * `Object.defineProperty` on non-jsdom Event objects.
 *
 * Note: calling `target.dispatchEvent(event)` directly resets `isTrusted` to
 * `false` per the DOM spec; use `dispatchTrustedEvent(target, event)` (or one
 * of the `dispatchTrusted*` wrappers) to dispatch with `isTrusted === true`.
 */
export function markTrustedEvent<T extends Event>(event: T): T {
  const utils = getJsdomUtils();
  const impl = utils?.tryImplForWrapper(event) as JsdomEventImpl | undefined;
  if (impl && typeof impl === 'object' && 'isTrusted' in impl) {
    impl.isTrusted = true;
    return event;
  }

  Object.defineProperty(event, 'isTrusted', {
    value: true,
    configurable: true,
  });
  return event;
}

export function createTrustedEvent(type: string, init?: EventInit): Event {
  return markTrustedEvent(new Event(type, init));
}

export function createTrustedKeyboardEvent(
  type: 'keydown' | 'keyup' | 'keypress',
  init: KeyboardEventInit = {},
): KeyboardEvent {
  return markTrustedEvent(
    new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    }),
  );
}

export function createTrustedMouseEvent(
  type: 'click' | 'mousedown' | 'mouseup',
  init: MouseEventInit = {},
): MouseEvent {
  return markTrustedEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    }),
  );
}

export function createTrustedPointerEvent(
  type: 'pointerdown' | 'pointerup',
  init: PointerEventInit = {},
): Event {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  return markTrustedEvent(
    new EventCtor(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    }),
  );
}

interface JsdomDocumentImpl extends JsdomTargetImpl {
  _defaultView?: unknown;
}

function resolveTargetImpl(utils: JsdomIdlUtils, target: EventTarget): JsdomTargetImpl | undefined {
  const direct = utils.tryImplForWrapper(target) as JsdomTargetImpl | undefined;
  if (direct && typeof direct._dispatch === 'function') {
    return direct;
  }

  if (
    (typeof window !== 'undefined' && target === window) ||
    target === (globalThis as unknown as EventTarget)
  ) {
    if (typeof document !== 'undefined') {
      const defaultView = document.defaultView;
      if (defaultView) {
        const winImpl = utils.tryImplForWrapper(defaultView) as JsdomTargetImpl | undefined;
        if (winImpl && typeof winImpl._dispatch === 'function') {
          return winImpl;
        }
      }
      const docImpl = utils.tryImplForWrapper(document) as JsdomDocumentImpl | undefined;
      if (docImpl?._defaultView) {
        const rawWinImpl = utils.tryImplForWrapper(docImpl._defaultView) as
          JsdomTargetImpl | undefined;
        if (rawWinImpl && typeof rawWinImpl._dispatch === 'function') {
          return rawWinImpl;
        }
      }
    }
  }

  return undefined;
}

/**
 * Dispatches an event on `target` with `event.isTrusted === true` through
 * jsdom's internal `_dispatch` path (preserving `isTrusted` across capture,
 * target, bubble, Shadow DOM, and React listeners).
 */
export function dispatchTrustedEvent<T extends Event>(target: EventTarget, event: T): T {
  markTrustedEvent(event);
  const utils = getJsdomUtils();
  const targetImpl = utils ? resolveTargetImpl(utils, target) : undefined;
  const eventImpl = utils?.tryImplForWrapper(event) as JsdomEventImpl | undefined;

  if (targetImpl && eventImpl) {
    act(() => {
      targetImpl._dispatch(eventImpl);
    });
    return event;
  }

  fireEvent(target as Document | Node | Window | Element, event);
  return event;
}

export function dispatchTrustedKeyDown(
  target: EventTarget,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  return dispatchTrustedEvent(target, createTrustedKeyboardEvent('keydown', init));
}

export function dispatchTrustedKeyUp(
  target: EventTarget,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  return dispatchTrustedEvent(target, createTrustedKeyboardEvent('keyup', init));
}

export function dispatchTrustedClick(target: EventTarget, init: MouseEventInit = {}): MouseEvent {
  return dispatchTrustedEvent(target, createTrustedMouseEvent('click', init));
}

export function dispatchTrustedPointerDown(
  target: EventTarget,
  init: PointerEventInit = {},
): Event {
  return dispatchTrustedEvent(target, createTrustedPointerEvent('pointerdown', init));
}

export function dispatchTrustedPointerUp(target: EventTarget, init: PointerEventInit = {}): Event {
  return dispatchTrustedEvent(target, createTrustedPointerEvent('pointerup', init));
}

export function dispatchTrustedInput(target: EventTarget, init: EventInit = {}): Event {
  return dispatchTrustedEvent(target, createTrustedEvent('input', { bubbles: true, ...init }));
}
