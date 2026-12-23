import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findRange, findTarget, jumpToMessage } from '@/app/rail/jump';

function rect(top: number, height: number, width = 400): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    width,
    height,
    right: width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function stubLayout(
  element: Element,
  options: {
    clientHeight?: number;
    scrollHeight?: number;
    top?: number;
    height?: number;
    scrollTo?: ReturnType<typeof vi.fn>;
  },
): void {
  Object.defineProperty(element, 'scrollIntoView', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
  if (options.clientHeight !== undefined) {
    Object.defineProperty(element, 'clientHeight', {
      value: options.clientHeight,
      configurable: true,
    });
  }
  if (options.scrollHeight !== undefined) {
    Object.defineProperty(element, 'scrollHeight', {
      value: options.scrollHeight,
      configurable: true,
    });
  }
  if (options.top !== undefined || options.height !== undefined) {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      rect(options.top ?? 0, options.height ?? 40),
    );
  }
  if (options.scrollTo) {
    Object.defineProperty(element, 'scrollTo', {
      value: options.scrollTo,
      writable: true,
      configurable: true,
    });
  }
}

describe('rail jumpToMessage', () => {
  const origRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
  const origScrollingEl = Object.getOwnPropertyDescriptor(Document.prototype, 'scrollingElement');

  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.body.className = '';
    stubLayout(document.documentElement, { clientHeight: 0, scrollHeight: 0, top: 0, height: 0 });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      value: () => rect(0, 0, 0),
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.body.className = '';
    if (origRangeRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', origRangeRect);
    } else {
      delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect;
    }
    if (origScrollingEl) {
      Object.defineProperty(Document.prototype, 'scrollingElement', origScrollingEl);
    } else {
      delete (document as unknown as Record<string, unknown>).scrollingElement;
    }
  });

  it('resolves IDs via getMessageElement, skips synthetic dom-* IDs, and matches markdown-stripped text with role and uniqueOnly guards', async () => {
    document.body.innerHTML = `
      <div class="conversation-container" id="turn-alpha">
        <user-query><div class="query-text"><p class="query-text-line">Explain **closures** in JS</p></div></user-query>
        <model-response>
          <message-content id="message-content-id-r_alpha">
            <div class="markdown"><p>A closure captures lexical bindings from outer scopes.</p></div>
          </message-content>
        </model-response>
      </div>
      <div id="dom-0" data-test-id="model-response">
        <div class="markdown"><p>Wrong synthetic node</p></div>
      </div>
      <div data-test-id="model-response" id="real-text-node">
        <div class="markdown"><p>A closure captures lexical bindings from outer scopes.</p></div>
      </div>
    `;

    const userNode = document.querySelector<HTMLElement>('user-query')!;
    const msgContent = document.getElementById('message-content-id-r_alpha')!;
    const realTextNode = document.getElementById('real-text-node')!;
    stubLayout(userNode, { height: 40 });
    stubLayout(msgContent, { height: 50 });
    stubLayout(realTextNode, { height: 50 });

    // Direct ID lookup via getMessageElement
    expect(
      await jumpToMessage({
        messageId: 'turn-alpha:user',
        index: 0,
        total: 4,
        preview: 'stale preview',
        role: 'user',
      }),
    ).toBe(true);
    expect(userNode.scrollIntoView).toHaveBeenCalled();

    // Missing stable ID with .conversation-container[id] present enforces uniqueOnly (2 duplicates -> miss)
    expect(
      findTarget({
        messageId: 'missing-id:assistant',
        index: 1,
        total: 4,
        preview: 'A closure captures lexical bindings from outer scopes.',
        role: 'assistant',
      }),
    ).toBeNull();

    // Synthetic dom-0 ID ignores #dom-0 and resolves by markdown-stripped preview with role filter
    const syntheticHit = findTarget({
      messageId: 'dom-0',
      index: 0,
      total: 4,
      preview: 'Explain **closures** in JS',
      role: 'user',
    });
    expect(syntheticHit?.element).toBe(userNode);
  });

  it('maps findRange across multiple text nodes, strips markdown, and falls back to 100-char prefix', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p><span>Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon</span> phi chi psi omega</p>';
    document.body.append(container);

    // Exact match across text nodes
    const exactRange = findRange(container, 'upsilon phi chi');
    expect(exactRange).not.toBeNull();
    expect(exactRange!.toString()).toBe('upsilon phi chi');

    // Long (>100 char) needle with trailing mismatch falls back to 100-char stripped prefix
    const longNeedle =
      '**Alpha** beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon trailing-mismatch-that-does-not-exist';
    const prefixRange = findRange(container, longNeedle);
    expect(prefixRange).not.toBeNull();
    expect(prefixRange!.toString().toLowerCase()).toContain('alpha beta gamma');
  });

  it('excludes bard-sidenav scrollers, probes proportional/edge growth, and cancels stale jumps via activeJumpSeq', async () => {
    vi.useFakeTimers();

    document.body.innerHTML = `
      <bard-sidenav>
        <infinite-scroller class="chat-history" id="sidenav-scroll"></infinite-scroller>
      </bard-sidenav>
      <chat-window>
        <infinite-scroller class="chat-history" id="main-scroll">
          <div data-test-id="model-response" id="existing-msg">
            <div class="markdown"><p>Existing latest reply</p></div>
          </div>
        </infinite-scroller>
      </chat-window>
    `;

    const sidenavScroll = document.getElementById('sidenav-scroll')!;
    const mainScroll = document.getElementById('main-scroll')!;
    const existingMsg = document.getElementById('existing-msg')!;
    stubLayout(sidenavScroll, { clientHeight: 500, scrollHeight: 2000 });
    stubLayout(mainScroll, { clientHeight: 500, scrollHeight: 1500 });
    stubLayout(existingMsg, { height: 50 });

    let currentTop = 600;
    let bottomLoaded = false;
    Object.defineProperty(mainScroll, 'scrollTop', {
      get: () => currentTop,
      set: (value: number) => {
        currentTop = value;
        if (value >= 1000 && !bottomLoaded) {
          bottomLoaded = true;
          mainScroll.insertAdjacentHTML(
            'beforeend',
            `<div data-test-id="model-response" id="late-bottom-msg"><div class="markdown"><p>Loaded after bottom edge probe</p></div></div>`,
          );
          Object.defineProperty(mainScroll, 'scrollHeight', { value: 2400, configurable: true });
        }
      },
      configurable: true,
    });

    // Start first jump targeting an unmounted message at ratio >= 0.5 (bottom edge probe)
    const staleJump = jumpToMessage({
      messageId: 'turn-9:assistant',
      index: 9,
      total: 10,
      preview: 'Message that never appears',
      role: 'assistant',
    });

    // Immediately start a newer jump that succeeds via bottom edge loading
    const newerJump = jumpToMessage({
      messageId: 'turn-8:assistant',
      index: 8,
      total: 10,
      preview: 'Loaded after bottom edge probe',
      role: 'assistant',
    });

    await vi.runAllTimersAsync();
    expect(await staleJump).toBe(false);
    expect(await newerJump).toBe(true);
    expect(document.getElementById('late-bottom-msg')!.scrollIntoView).toHaveBeenCalled();
  });

  it('flashes theme-aware outline color for 1,600ms and restores previous styles', async () => {
    vi.useFakeTimers();

    document.body.innerHTML = `
      <div class="conversation-container" id="flash-turn">
        <user-query><div class="query-text"><p>Flash target</p></div></user-query>
      </div>
    `;
    const userNode = document.querySelector<HTMLElement>('user-query')!;
    stubLayout(userNode, { height: 48 });
    userNode.style.outline = '1px solid red';
    userNode.style.outlineOffset = '2px';

    // Light mode outline (#0b57d0 -> rgb(11, 87, 208))
    expect(await jumpToMessage({ messageId: 'flash-turn:user', index: 0, total: 1 })).toBe(true);
    expect(userNode.style.outline).toMatch(/#0b57d0|rgb\(11,\s*87,\s*208\)/i);
    expect(userNode.style.outlineOffset).toBe('4px');

    vi.advanceTimersByTime(1_600);
    expect(userNode.style.outline).toBe('1px solid red');
    expect(userNode.style.outlineOffset).toBe('2px');

    // Dark mode outline (#a8c7fa -> rgb(168, 199, 250))
    document.documentElement.classList.add('dark');
    expect(await jumpToMessage({ messageId: 'flash-turn:user', index: 0, total: 1 })).toBe(true);
    expect(userNode.style.outline).toMatch(/#a8c7fa|rgb\(168,\s*199,\s*250\)/i);

    vi.advanceTimersByTime(1_600);
    expect(userNode.style.outline).toBe('1px solid red');
  });

  it('returns false and restores initial scrollTop when target is not found or no scroller exists', async () => {
    vi.useFakeTimers();

    // No scroller at all -> immediately returns false
    expect(
      await jumpToMessage({
        messageId: 'missing',
        index: 0,
        total: 2,
        preview: 'Not present',
      }),
    ).toBe(false);

    // With scroller, restores initial scrollTop after all probes miss
    document.body.innerHTML = `
      <chat-window>
        <infinite-scroller class="chat-history" id="miss-scroll"></infinite-scroller>
      </chat-window>
    `;
    const scroller = document.getElementById('miss-scroll')!;
    stubLayout(scroller, { clientHeight: 400, scrollHeight: 1600 });
    scroller.scrollTop = 320;

    const promise = jumpToMessage({
      messageId: 'missing-2',
      index: 1,
      total: 5,
      preview: 'Never rendered',
    });

    await vi.runAllTimersAsync();
    expect(await promise).toBe(false);
    expect(scroller.scrollTop).toBe(320);
  });
});
