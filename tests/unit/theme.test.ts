import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeTheme, resolveTheme } from '@/app/theme';

interface MockMediaQueryController {
  mediaQueryList: MediaQueryList;
  setMatches: (matches: boolean) => void;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

const activeDisposers: Array<() => void> = [];

function trackDispose(dispose: () => void): () => void {
  activeDisposers.push(dispose);
  return dispose;
}

function stubMatchMedia(initialMatches: boolean): MockMediaQueryController {
  let matches = initialMatches;
  const listeners = new Set<EventListenerOrEventListenerObject>();

  const addEventListener = vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
    if (type === 'change') {
      listeners.add(listener);
    }
  });
  const removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === 'change') {
        listeners.delete(listener);
      }
    },
  );

  const mediaQueryList = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener,
    removeEventListener,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => mediaQueryList),
  );

  return {
    mediaQueryList,
    addEventListener,
    removeEventListener,
    setMatches: (next: boolean) => {
      matches = next;
      const event = new Event('change');
      for (const listener of [...listeners]) {
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      }
    },
  };
}

async function flushMutations(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function resetDom(): void {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('data-theme');
  if (!document.body) {
    const body = document.createElement('body');
    document.documentElement.append(body);
  }
  document.body.className = '';
  document.body.innerHTML = '';
}

afterEach(() => {
  while (activeDisposers.length > 0) {
    activeDisposers.pop()?.();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDom();
});

describe('resolveTheme', () => {
  it('returns explicit light and dark modes regardless of DOM or matchMedia', () => {
    document.documentElement.classList.add('dark');
    document.body.classList.add('dark-theme');
    stubMatchMedia(true);

    expect(resolveTheme('light')).toBe('light');

    document.documentElement.className = 'light';
    document.body.className = 'light-theme';
    stubMatchMedia(false);

    expect(resolveTheme('dark')).toBe('dark');
  });

  it('resolves dark from html and body classes and data-theme attribute', () => {
    stubMatchMedia(false);

    document.documentElement.classList.add('dark');
    expect(resolveTheme('system')).toBe('dark');
    resetDom();

    document.documentElement.classList.add('dark-theme');
    expect(resolveTheme('system')).toBe('dark');
    resetDom();

    document.body.classList.add('dark-theme');
    expect(resolveTheme('system')).toBe('dark');
    resetDom();

    document.documentElement.setAttribute('data-theme', 'dark');
    expect(resolveTheme('system')).toBe('dark');
  });

  it('resolves light from html and body classes and data-theme attribute even when matchMedia is dark', () => {
    stubMatchMedia(true);

    document.documentElement.classList.add('light');
    expect(resolveTheme('system')).toBe('light');
    resetDom();

    document.documentElement.classList.add('light-theme');
    expect(resolveTheme('system')).toBe('light');
    resetDom();

    document.body.classList.add('light-theme');
    expect(resolveTheme('system')).toBe('light');
    resetDom();

    document.documentElement.setAttribute('data-theme', 'light');
    expect(resolveTheme('system')).toBe('light');
  });

  it('applies Gemini theme-host and bard-sidenav light heuristics unless body has dark-theme', () => {
    stubMatchMedia(true);

    document.body.classList.add('theme-host');
    expect(resolveTheme('system')).toBe('light');

    document.body.classList.add('dark-theme');
    expect(resolveTheme('system')).toBe('dark');
    resetDom();

    document.body.append(document.createElement('bard-sidenav'));
    expect(resolveTheme('system')).toBe('light');

    document.body.classList.add('dark-theme');
    expect(resolveTheme('system')).toBe('dark');
  });

  it('falls back to matchMedia("(prefers-color-scheme: dark)") when no DOM hints exist', () => {
    stubMatchMedia(true);
    expect(resolveTheme('system')).toBe('dark');

    stubMatchMedia(false);
    expect(resolveTheme('system')).toBe('light');

    vi.stubGlobal('matchMedia', undefined);
    expect(resolveTheme('system')).toBe('light');
  });
});

describe('observeTheme', () => {
  it('notifies on document.body class mutations', async () => {
    stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('system', onChange));

    expect(onChange).not.toHaveBeenCalled();

    document.body.classList.add('dark-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');

    document.body.classList.remove('dark-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('light');
  });

  it('notifies on documentElement class and data-theme attribute mutations', async () => {
    stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('system', onChange));

    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');

    document.documentElement.removeAttribute('data-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('light');

    document.documentElement.classList.add('dark');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenLastCalledWith('dark');
  });

  it('re-attaches body observer when document.body is replaced and ignores detached body', async () => {
    stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('system', onChange));

    const oldBody = document.body;
    const newBody = document.createElement('body');
    document.documentElement.replaceChild(newBody, oldBody);
    await flushMutations();
    expect(onChange).not.toHaveBeenCalled();

    oldBody.classList.add('dark-theme');
    await flushMutations();
    expect(onChange).not.toHaveBeenCalled();

    newBody.classList.add('dark-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');

    newBody.classList.remove('dark-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('light');
  });

  it('notifies on matchMedia change events', () => {
    const media = stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('system', onChange));

    media.setMatches(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');

    media.setMatches(false);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('light');
  });

  it('deduplicates unchanged theme values across DOM and matchMedia events', async () => {
    const media = stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('system', onChange));

    document.body.classList.add('unrelated-class');
    await flushMutations();
    media.setMatches(false);
    expect(onChange).not.toHaveBeenCalled();

    document.body.classList.add('dark-theme');
    await flushMutations();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');

    document.documentElement.classList.add('dark');
    await flushMutations();
    media.setMatches(true);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('does not emit for explicit theme modes', async () => {
    const media = stubMatchMedia(false);
    const onChange = vi.fn();
    trackDispose(observeTheme('light', onChange));

    document.body.classList.add('dark-theme');
    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();
    media.setMatches(true);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('disconnects observers and removes matchMedia listener on dispose', async () => {
    const media = stubMatchMedia(false);
    const onChange = vi.fn();
    const dispose = observeTheme('system', onChange);

    expect(media.addEventListener).toHaveBeenCalledTimes(1);
    const registeredListener = media.addEventListener.mock.calls[0]?.[1];

    dispose();

    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
    expect(media.removeEventListener).toHaveBeenCalledWith('change', registeredListener);

    document.body.classList.add('dark-theme');
    document.documentElement.setAttribute('data-theme', 'dark');
    const replacementBody = document.createElement('body');
    replacementBody.classList.add('dark-theme');
    document.documentElement.replaceChild(replacementBody, document.body);
    await flushMutations();
    media.setMatches(true);

    expect(onChange).not.toHaveBeenCalled();
  });
});
