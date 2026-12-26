import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDebouncedObserver } from '@/gemini/observers';

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', {
    value: hidden,
    configurable: true,
  });
}

describe('createDebouncedObserver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setDocumentHidden(false);
    document.body.innerHTML = '<div id="target"></div>';
  });

  afterEach(() => {
    setDocumentHidden(false);
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('schedules an initial callback and coalesces rapid DOM mutations within debounceMs', async () => {
    const target = document.getElementById('target')!;
    const callback = vi.fn();
    const handle = createDebouncedObserver(target, callback, { debounceMs: 120 });

    handle.start();
    // Calling start() a second time is a no-op.
    handle.start();

    vi.advanceTimersByTime(119);
    expect(callback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);

    // Burst of DOM mutations coalesces into a single debounced callback.
    target.appendChild(document.createElement('span'));
    target.appendChild(document.createElement('span'));
    await Promise.resolve();

    vi.advanceTimersByTime(119);
    expect(callback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(2);

    handle.stop();
  });

  it('uses the default 250ms debounce when debounceMs is omitted', () => {
    const target = document.getElementById('target')!;
    const callback = vi.fn();
    const handle = createDebouncedObserver(target, callback);

    handle.start();
    vi.advanceTimersByTime(249);
    expect(callback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);

    handle.stop();
  });

  it('throttles scheduled callbacks to 1000ms while document.hidden is true', async () => {
    const target = document.getElementById('target')!;
    const callback = vi.fn();
    setDocumentHidden(true);

    const handle = createDebouncedObserver(target, callback, { debounceMs: 100 });
    handle.start();

    vi.advanceTimersByTime(999);
    expect(callback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);

    // Subsequent mutation while still hidden also uses the 1000ms throttle.
    target.appendChild(document.createElement('p'));
    await Promise.resolve();

    vi.advanceTimersByTime(999);
    expect(callback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(2);

    handle.stop();
  });

  it('resumes scheduling on visibilitychange when the tab becomes visible and ignores hidden visibilitychange', () => {
    const target = document.getElementById('target')!;
    const callback = vi.fn();
    setDocumentHidden(true);

    const handle = createDebouncedObserver(target, callback, { debounceMs: 80 });
    handle.start();

    // Flush the initial hidden-tab tick so no timer is pending.
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);

    // visibilitychange while still hidden does not schedule a callback.
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);

    // Returning to visible triggers visibilitychange resume using normal debounceMs.
    setDocumentHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));

    vi.advanceTimersByTime(79);
    expect(callback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(2);

    handle.stop();
  });

  it('clears pending timers, disconnects the observer, and removes visibilitychange on stop()', async () => {
    const target = document.getElementById('target')!;
    const callback = vi.fn();
    const handle = createDebouncedObserver(target, callback, {
      debounceMs: 100,
      attributes: true,
      attributeFilter: ['data-state'],
      characterData: true,
    });

    // stop() before start() is a safe no-op.
    handle.stop();

    handle.start();
    // Stop before the initial timer fires -> pending timer must be cleared.
    handle.stop();
    // Calling stop() twice is a safe no-op.
    handle.stop();

    vi.advanceTimersByTime(2000);
    expect(callback).not.toHaveBeenCalled();

    // Mutations and visibilitychange after stop() do not trigger the callback.
    target.setAttribute('data-state', 'changed');
    target.appendChild(document.createTextNode('hello'));
    await Promise.resolve();
    document.dispatchEvent(new Event('visibilitychange'));

    vi.advanceTimersByTime(2000);
    expect(callback).not.toHaveBeenCalled();
  });

  it('observes attributeFilter and characterData mutations when enabled', async () => {
    const target = document.getElementById('target')!;
    const text = document.createTextNode('initial');
    target.appendChild(text);

    const callback = vi.fn();
    const handle = createDebouncedObserver(target, callback, {
      debounceMs: 50,
      attributes: true,
      attributeFilter: ['data-watched'],
      characterData: true,
    });

    handle.start();
    vi.advanceTimersByTime(50);
    expect(callback).toHaveBeenCalledTimes(1);

    // Filtered-out attribute does not trigger.
    target.setAttribute('data-ignored', '1');
    await Promise.resolve();
    vi.advanceTimersByTime(50);
    expect(callback).toHaveBeenCalledTimes(1);

    // Watched attribute triggers.
    target.setAttribute('data-watched', '1');
    await Promise.resolve();
    vi.advanceTimersByTime(50);
    expect(callback).toHaveBeenCalledTimes(2);

    // CharacterData mutation triggers.
    text.data = 'updated';
    await Promise.resolve();
    vi.advanceTimersByTime(50);
    expect(callback).toHaveBeenCalledTimes(3);

    handle.stop();
  });
});
