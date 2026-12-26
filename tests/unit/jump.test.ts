import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findRange, findTarget, jumpToMessage } from '@/app/rail/jump';

function makeRect(top: number, height: number, width = 400): DOMRect {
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

function mockLayout(
  element: Element,
  metrics: {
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
  if (metrics.clientHeight !== undefined) {
    Object.defineProperty(element, 'clientHeight', {
      value: metrics.clientHeight,
      configurable: true,
    });
  }
  if (metrics.scrollHeight !== undefined) {
    Object.defineProperty(element, 'scrollHeight', {
      value: metrics.scrollHeight,
      configurable: true,
    });
  }
  if (metrics.top !== undefined || metrics.height !== undefined) {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      makeRect(metrics.top ?? 0, metrics.height ?? 40),
    );
  }
  if (metrics.scrollTo) {
    Object.defineProperty(element, 'scrollTo', {
      value: metrics.scrollTo,
      writable: true,
      configurable: true,
    });
  }
}

function renderClassicTurn(containerId: string, userText: string, assistantText: string): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <div class="conversation-container" id="${containerId}">
      <user-query>
        <div class="query-text">
          <p class="query-text-line">${userText}</p>
        </div>
      </user-query>
      <model-response>
        <message-content id="message-content-id-r_${containerId}">
          <div class="markdown"><p>${assistantText}</p></div>
        </message-content>
      </model-response>
    </div>
  `,
  );
}

function renderIslandTurn(
  userText: string,
  assistantText: string,
  attrs?: { userAttr?: string; assistantAttr?: string },
): void {
  const userAttr = attrs?.userAttr ? ` ${attrs.userAttr}` : '';
  const assistantAttr = attrs?.assistantAttr ? ` ${attrs.assistantAttr}` : '';
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <declared-route-island-page>
      <article>
        <section>
          <div data-test-id="user-query"${userAttr}>
            <div data-test-id="user-prompt-content"><p>${userText}</p></div>
          </div>
          <div data-test-id="model-response"${assistantAttr}>
            <div class="markdown"><p>${assistantText}</p></div>
          </div>
        </section>
      </article>
    </declared-route-island-page>
  `,
  );
}

describe('jumpToMessage', () => {
  const originalScrollingElementDescriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'scrollingElement',
  );
  const originalRangeRectDescriptor = Object.getOwnPropertyDescriptor(
    Range.prototype,
    'getBoundingClientRect',
  );

  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.body.className = '';
    mockLayout(document.documentElement, { clientHeight: 0, scrollHeight: 0, top: 0, height: 0 });
    document.documentElement.scrollTop = 0;
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      value: () => makeRect(0, 0, 0),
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
    if (originalScrollingElementDescriptor) {
      Object.defineProperty(
        Document.prototype,
        'scrollingElement',
        originalScrollingElementDescriptor,
      );
    } else {
      delete (document as unknown as Record<string, unknown>).scrollingElement;
    }
    if (originalRangeRectDescriptor) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', originalRangeRectDescriptor);
    } else {
      delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect;
    }
  });

  describe('classic ID resolution', () => {
    it('resolves classic .conversation-container user and assistant IDs directly', async () => {
      renderClassicTurn('turn-abc', 'First classic question', 'First classic answer');
      const userNode = document.querySelector<HTMLElement>('user-query')!;
      const modelNode = document.querySelector<HTMLElement>('model-response')!;
      mockLayout(userNode, { height: 48 });
      mockLayout(modelNode, { height: 64 });

      const userHit = await jumpToMessage({
        messageId: 'turn-abc:user',
        index: 0,
        total: 2,
        preview: 'Unrelated stale preview',
        role: 'user',
      });
      expect(userHit).toBe(true);
      expect(userNode.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(userNode.style.outline).toContain('2px solid');

      const assistantHit = await jumpToMessage({
        messageId: 'message-content-id-r_turn-abc',
        index: 1,
        total: 2,
        preview: 'Another stale preview',
        role: 'assistant',
      });
      expect(assistantHit).toBe(true);
      const messageContent = document.getElementById('message-content-id-r_turn-abc')!;
      expect(messageContent.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
    });

    it('honors a literal DOM container id like turn-1 and preserves preview text for range flashing', async () => {
      renderClassicTurn(
        'turn-1',
        'How should I design bookmarks that survive DOM changes?',
        'Anchor to stable identifiers.',
      );
      const userNode = document.querySelector<HTMLElement>('user-query')!;
      const modelNode = document.querySelector<HTMLElement>('model-response')!;
      const queryLine = document.querySelector<HTMLElement>('.query-text-line')!;
      const answerParagraph = modelNode.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(userNode, { height: 48 });
      mockLayout(modelNode, { height: 64 });
      mockLayout(queryLine, { height: 24 });
      mockLayout(answerParagraph, { height: 24 });
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
        value: () => makeRect(120, 24),
        writable: true,
        configurable: true,
      });

      expect(
        findTarget({
          messageId: 'turn-1:user',
          index: 0,
          total: 2,
          preview: 'How should I design bookmarks that survive DOM changes?',
          role: 'user',
        }),
      ).toEqual({
        element: userNode,
        text: 'how should i design bookmarks that survive dom changes?',
      });

      const userHit = await jumpToMessage({
        messageId: 'turn-1:user',
        index: 0,
        total: 2,
        preview: 'How should I design bookmarks that survive DOM changes?',
        role: 'user',
      });
      expect(userHit).toBe(true);
      expect(queryLine.style.outline).toContain('2px solid');
      expect(userNode.style.outline).toBe('');

      expect(
        findTarget({
          messageId: 'turn-1:assistant',
          index: 1,
          total: 2,
          preview: 'Anchor to stable identifiers.',
          role: 'assistant',
        }),
      ).toEqual({
        element: modelNode,
        text: 'anchor to stable identifiers.',
      });

      const assistantHit = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 2,
        preview: 'Anchor to stable identifiers.',
        role: 'assistant',
      });
      expect(assistantHit).toBe(true);
      expect(answerParagraph.style.outline).toContain('2px solid');
      expect(modelNode.style.outline).toBe('');
    });
  });

  describe('Island UI positional ID drift and preview matching', () => {
    it('matches target.preview instead of trusting a drifted turn-<index>:<role> ID', async () => {
      // Simulate virtualized history prepending two turns so the original turn-1:assistant
      // is now at DOM index 3 while index 1 holds a different assistant reply.
      renderIslandTurn('Prepended prompt 1', 'Prepended assistant answer one');
      renderIslandTurn('Target prompt 2', 'This is the exact target assistant response to find');

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      const wrongResponse = responses[0]!;
      const targetResponse = responses[1]!;
      mockLayout(wrongResponse, { height: 60 });
      mockLayout(targetResponse, { height: 60 });

      const ok = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'This is the exact target assistant response to find',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(wrongResponse.scrollIntoView).not.toHaveBeenCalled();
      expect(targetResponse.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(targetResponse.style.outline).toContain('2px solid');
    });

    it('does not fall back to findById when a positional turn ID has a non-empty preview not in DOM', async () => {
      renderIslandTurn('Visible prompt', 'Completely different visible response');
      const visibleResponse = document.querySelector<HTMLElement>(
        '[data-test-id="model-response"]',
      )!;
      mockLayout(visibleResponse, { height: 60 });

      const ok = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'An unmounted historical response that is not in the DOM yet',
        role: 'assistant',
      });

      expect(ok).toBe(false);
      expect(visibleResponse.scrollIntoView).not.toHaveBeenCalled();
    });

    it('falls back to findById for a positional turn ID only when target.preview is empty', async () => {
      renderIslandTurn('Visible prompt', 'Visible assistant response');
      const visibleResponse = document.querySelector<HTMLElement>(
        '[data-test-id="model-response"]',
      )!;
      mockLayout(visibleResponse, { height: 60 });

      const ok = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 2,
        preview: '   ',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(visibleResponse.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
    });

    it('treats dom-<n> synthetic IDs as non-trustable and matches by preview instead', async () => {
      document.body.innerHTML = `
        <div id="dom-0" data-test-id="model-response"><div class="markdown"><p>Wrong synthetic dom-0 node</p></div></div>
        <div data-test-id="model-response"><div class="markdown"><p>Actual message matched by preview text</p></div></div>
      `;
      const nodes = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      mockLayout(nodes[0]!, { height: 50 });
      mockLayout(nodes[1]!, { height: 50 });

      const ok = await jumpToMessage({
        messageId: 'dom-0',
        index: 1,
        total: 2,
        preview: 'Actual message matched by preview text',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(nodes[0]!.scrollIntoView).not.toHaveBeenCalled();
      expect(nodes[1]!.scrollIntoView).toHaveBeenCalled();
    });
  });

  describe('idAttributesInDom and uniqueOnly text matching', () => {
    it.each([
      ['.conversation-container[id]', '<div class="conversation-container" id="c1"></div>'],
      ['[data-message-id]', '<div data-message-id="m1"></div>'],
      ['[data-turn-id]', '<div data-turn-id="t1"></div>'],
      ['[data-ve-uid]', '<div data-ve-uid="v1"></div>'],
      ['message-content[id]', '<message-content id="mc1"></message-content>'],
    ])('enforces uniqueOnly guard when %s is present in the DOM', async (_label, markerHtml) => {
      document.body.insertAdjacentHTML('beforeend', markerHtml);
      renderIslandTurn('Prompt A', 'Repeated assistant answer across turns');
      renderIslandTurn('Prompt B', 'Repeated assistant answer across turns');
      renderIslandTurn('Prompt C', 'Unique assistant answer in this thread');

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      responses.forEach((el) => mockLayout(el, { height: 50 }));

      // Duplicate preview must be rejected under uniqueOnly when stable ID is missing.
      const ambiguous = await jumpToMessage({
        messageId: 'missing-stable-id:assistant',
        index: 1,
        total: 6,
        preview: 'Repeated assistant answer across turns',
        role: 'assistant',
      });
      expect(ambiguous).toBe(false);

      // Unique preview succeeds under uniqueOnly.
      const unique = await jumpToMessage({
        messageId: 'missing-stable-id:assistant',
        index: 5,
        total: 6,
        preview: 'Unique assistant answer in this thread',
        role: 'assistant',
      });
      expect(unique).toBe(true);
      expect(responses[2]!.scrollIntoView).toHaveBeenCalled();
    });

    it('disambiguates duplicate previews proportionally when uniqueOnly is not active', async () => {
      renderIslandTurn('Prompt 1', 'Identical assistant response body');
      renderIslandTurn('Prompt 2', 'Identical assistant response body');
      renderIslandTurn('Prompt 3', 'Identical assistant response body');

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      responses.forEach((el) => mockLayout(el, { height: 50 }));

      const ok = await jumpToMessage({
        messageId: null,
        index: 5,
        total: 6,
        preview: 'Identical assistant response body',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(responses[2]!.scrollIntoView).toHaveBeenCalled();
      expect(responses[0]!.scrollIntoView).not.toHaveBeenCalled();
    });

    it('handles short exact needles, long markdown previews, role filtering, and Island section fallback', async () => {
      const longBody = `${'Alpha section details about rendering. '.repeat(5)}Middle unique marker phrase for needle matching. ${'Omega footer details about caching. '.repeat(5)}`;
      renderIslandTurn('ok', 'ok');
      renderIslandTurn('Long question', longBody);

      const userQueries = document.querySelectorAll<HTMLElement>('[data-test-id="user-query"]');
      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      userQueries.forEach((el) => mockLayout(el, { height: 40 }));
      responses.forEach((el) => mockLayout(el, { height: 60 }));

      // Short preview (<= 24 chars) requires exact match and filters by role.
      const shortUser = await jumpToMessage({
        index: 0,
        total: 4,
        preview: 'ok',
        role: 'user',
      });
      expect(shortUser).toBe(true);
      expect(userQueries[0]!.scrollIntoView).toHaveBeenCalled();

      // Long markdown preview (> 240 chars) strips markdown syntax and matches rendered text.
      const longHit = await jumpToMessage({
        index: 3,
        total: 4,
        preview: `## Heading\n\n${longBody.replace('Middle unique marker phrase', '**Middle unique marker phrase**')}`,
        role: 'assistant',
      });
      expect(longHit).toBe(true);
      expect(responses[1]!.scrollIntoView).toHaveBeenCalled();

      // Fallback to declared-route-island-page section when no MESSAGE_SELECTOR nodes exist.
      document.body.innerHTML = `
        <declared-route-island-page>
          <section><p>Section-only Island transcript entry</p></section>
        </declared-route-island-page>
      `;
      const section = document.querySelector<HTMLElement>('declared-route-island-page section')!;
      mockLayout(section, { height: 60 });

      const sectionHit = await jumpToMessage({
        index: 0,
        total: 1,
        preview: 'Section-only Island transcript entry',
      });
      expect(sectionHit).toBe(true);
      expect(section.scrollIntoView).toHaveBeenCalled();
    });
  });

  describe('zero-height flashElement fallbacks and flash lifecycle', () => {
    it('falls back from zero-height elements to .conversation-container, MESSAGE_SELECTOR, and Island section', async () => {
      vi.useFakeTimers();

      // 1. Classic .conversation-container fallback
      renderClassicTurn('zero-classic', 'Classic zero prompt', 'Classic zero answer');
      const classicContainer = document.getElementById('zero-classic')!;
      const classicResponse = classicContainer.querySelector<HTMLElement>('model-response')!;
      mockLayout(classicContainer, { height: 120 });
      mockLayout(classicResponse, { height: 0 });

      await jumpToMessage({
        messageId: 'zero-classic:assistant',
        index: 1,
        total: 2,
        role: 'assistant',
      });
      expect(classicContainer.style.outline).toContain('2px solid');
      expect(classicResponse.style.outline).toBe('');

      // 2. Island UI MESSAGE_SELECTOR fallback (inner element has height 0, message node has height > 0)
      document.body.innerHTML = `
        <declared-route-island-page>
          <section>
            <div data-test-id="model-response">
              <message-content id="mc-zero-inner"><p>Inner zero height</p></message-content>
            </div>
          </section>
        </declared-route-island-page>
      `;
      const islandSection = document.querySelector<HTMLElement>(
        'declared-route-island-page section',
      )!;
      const islandMsg = document.querySelector<HTMLElement>('[data-test-id="model-response"]')!;
      const innerContent = document.getElementById('mc-zero-inner')!;
      mockLayout(islandSection, { height: 140 });
      mockLayout(islandMsg, { height: 90 });
      mockLayout(innerContent, { height: 0 });

      await jumpToMessage({ messageId: 'mc-zero-inner', index: 0, total: 1, role: 'assistant' });
      expect(islandMsg.style.outline).toContain('2px solid');
      expect(islandSection.style.outline).toBe('');

      // 3. Island UI section fallback (both inner and message node have height 0)
      mockLayout(islandMsg, { height: 0 });
      document.documentElement.classList.add('dark');
      islandSection.style.outline = '1px dashed gray';

      await jumpToMessage({ messageId: 'mc-zero-inner', index: 0, total: 1, role: 'assistant' });
      expect(islandSection.style.outline).toContain('2px solid');

      // Re-flashing before 1600ms keeps the original saved outline and restores it after timeout.
      vi.advanceTimersByTime(800);
      await jumpToMessage({ messageId: 'mc-zero-inner', index: 0, total: 1, role: 'assistant' });
      vi.advanceTimersByTime(1_000);
      expect(islandSection.style.outline).toContain('2px solid');
      vi.advanceTimersByTime(700);
      expect(islandSection.style.outline).toBe('1px dashed gray');
    });
  });

  describe('findRange scrolling and highlighting', () => {
    it('scrolls a container scroller cleanly to a matched text range', async () => {
      document.body.innerHTML = `
        <chat-window>
          <infinite-scroller class="chat-history">
            <div data-test-id="model-response">
              <div class="markdown">
                <p>Intro paragraph.</p>
                <p><span>Target range text</span> across <strong>multiple</strong> nodes in paragraph.</p>
              </div>
            </div>
          </infinite-scroller>
        </chat-window>
      `;

      const scroller = document.querySelector<HTMLElement>(
        'chat-window infinite-scroller.chat-history',
      )!;
      const scrollToSpy = vi.fn();
      scroller.scrollTop = 300;
      mockLayout(scroller, {
        clientHeight: 500,
        scrollHeight: 2000,
        top: 100,
        height: 500,
        scrollTo: scrollToSpy,
      });

      const targetParagraph = document.querySelectorAll<HTMLElement>('p')[1]!;
      mockLayout(targetParagraph, { top: 450, height: 32 });

      const rangeRectSpy = vi
        .spyOn(Range.prototype, 'getBoundingClientRect')
        .mockReturnValue(makeRect(450, 24));

      const ok = await jumpToMessage({
        index: 0,
        total: 1,
        preview: 'Target range text across multiple nodes in paragraph.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(rangeRectSpy).toHaveBeenCalled();
      // top = 300 + (450 - 100) - 500 * 0.28 = 300 + 350 - 140 = 510
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 510, behavior: 'smooth' });
      expect(targetParagraph.style.outline).toContain('2px solid');
    });

    it('scrolls document.scrollingElement without double-counting viewport scrollTop', async () => {
      renderIslandTurn(
        'User prompt',
        'Detailed explanation spanning multiple words for root scroller range test.',
      );

      const root = document.documentElement;
      const scrollToSpy = vi.fn();
      root.scrollTop = 500;
      // On a scrolled documentElement, getBoundingClientRect().top is -scrollTop (-500).
      mockLayout(root, {
        clientHeight: 1000,
        scrollHeight: 3000,
        top: -500,
        height: 3000,
        scrollTo: scrollToSpy,
      });
      Object.defineProperty(document, 'scrollingElement', {
        value: root,
        configurable: true,
      });

      const paragraph = document.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(paragraph, { top: 200, height: 28 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(200, 20));

      const ok = await jumpToMessage({
        index: 1,
        total: 2,
        preview: 'Detailed explanation spanning multiple words for root scroller range test.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      // Without double-counting: 500 + 200 - 1000 * 0.28 = 420 (not 920!)
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 420, behavior: 'smooth' });
      expect(paragraph.style.outline).toContain('2px solid');
    });

    it('falls back to block.scrollIntoView when a range matches without an active scroller', async () => {
      renderIslandTurn(
        'User prompt',
        'Standalone range paragraph when no scrollable ancestor exists.',
      );
      const paragraph = document.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(paragraph, { top: 150, height: 24 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(150, 20));

      const ok = await jumpToMessage({
        index: 1,
        total: 2,
        preview: 'Standalone range paragraph when no scrollable ancestor exists.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(paragraph.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(paragraph.style.outline).toContain('2px solid');
    });
  });

  describe('threadScroller overlay, root fallback, and bard-sidenav exclusion', () => {
    it('accepts overflow-y: overlay ancestors and excludes bard-sidenav scrollers', async () => {
      document.body.innerHTML = `
        <bard-sidenav>
          <infinite-scroller class="chat-history" id="sidenav-scroller"></infinite-scroller>
        </bard-sidenav>
        <div id="overlay-scroller">
          <declared-route-island-page>
            <article>
              <section>
                <div data-test-id="model-response">
                  <div class="markdown">
                    <p>Overlay scroller paragraph with enough length for range matching.</p>
                  </div>
                </div>
              </section>
            </article>
          </declared-route-island-page>
        </div>
      `;

      const sidenavScroller = document.getElementById('sidenav-scroller')!;
      const sidenavScrollTo = vi.fn();
      mockLayout(sidenavScroller, {
        clientHeight: 600,
        scrollHeight: 2000,
        scrollTo: sidenavScrollTo,
      });

      const overlayScroller = document.getElementById('overlay-scroller')!;
      const overlayScrollTo = vi.fn();
      overlayScroller.scrollTop = 100;
      mockLayout(overlayScroller, {
        clientHeight: 500,
        scrollHeight: 2000,
        top: 50,
        height: 500,
        scrollTo: overlayScrollTo,
      });

      const originalGetComputedStyle = window.getComputedStyle;
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
        if (el === overlayScroller) {
          return { overflowY: 'overlay' } as CSSStyleDeclaration;
        }
        return originalGetComputedStyle(el);
      });

      const paragraph = document.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(paragraph, { top: 300, height: 24 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(300, 24));

      const ok = await jumpToMessage({
        index: 0,
        total: 1,
        preview: 'Overlay scroller paragraph with enough length for range matching.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(sidenavScrollTo).not.toHaveBeenCalled();
      expect(overlayScrollTo).toHaveBeenCalledWith({ top: 210, behavior: 'smooth' });
    });

    it('skips scrollable ancestors inside bard-sidenav and returns false when root is not scrollable', async () => {
      document.body.innerHTML = `
        <bard-sidenav>
          <div id="sidenav-wrapper" style="overflow-y: auto">
            <div data-test-id="model-response"><div class="markdown"><p>Sidebar preview</p></div></div>
          </div>
        </bard-sidenav>
      `;
      const sidenavWrapper = document.getElementById('sidenav-wrapper')!;
      mockLayout(sidenavWrapper, { clientHeight: 600, scrollHeight: 2000 });

      // Root has scrollHeight === clientHeight (not scrollable).
      mockLayout(document.documentElement, { clientHeight: 800, scrollHeight: 800 });
      Object.defineProperty(document, 'scrollingElement', {
        value: document.documentElement,
        configurable: true,
      });

      const ok = await jumpToMessage({
        index: 0,
        total: 10,
        preview: 'Message not in DOM at all',
        role: 'assistant',
      });

      expect(ok).toBe(false);
    });

    it('skips non-overflowing overflow-y: auto inner wrappers and scrolls the outer overflowing ancestor', async () => {
      document.body.innerHTML = `
        <div id="outer-scroller" style="overflow-y: auto">
          <div id="inner-wrapper" style="overflow-y: auto">
            <declared-route-island-page>
              <article>
                <section>
                  <div data-test-id="model-response">
                    <div class="markdown">
                      <p>Paragraph inside a non-overflowing inner wrapper and overflowing outer container.</p>
                    </div>
                  </div>
                </section>
              </article>
            </declared-route-island-page>
          </div>
        </div>
      `;

      const outerScroller = document.getElementById('outer-scroller')!;
      const innerWrapper = document.getElementById('inner-wrapper')!;
      const outerScrollTo = vi.fn();
      const innerScrollTo = vi.fn();
      outerScroller.scrollTop = 200;
      mockLayout(outerScroller, {
        clientHeight: 500,
        scrollHeight: 2000,
        top: 50,
        height: 500,
        scrollTo: outerScrollTo,
      });
      mockLayout(innerWrapper, {
        clientHeight: 600,
        scrollHeight: 600,
        top: 50,
        height: 600,
        scrollTo: innerScrollTo,
      });

      const paragraph = document.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(paragraph, { top: 350, height: 24 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(350, 24));

      const ok = await jumpToMessage({
        index: 0,
        total: 1,
        preview:
          'Paragraph inside a non-overflowing inner wrapper and overflowing outer container.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(innerScrollTo).not.toHaveBeenCalled();
      // top = 200 + (350 - 50) - 500 * 0.28 = 200 + 300 - 140 = 360
      expect(outerScrollTo).toHaveBeenCalledWith({ top: 360, behavior: 'smooth' });
      expect(paragraph.style.outline).toContain('2px solid');
    });

    it('skips non-overflowing overflow-y: auto ancestors and falls back to document.scrollingElement', async () => {
      document.body.innerHTML = `
        <div id="static-wrapper" style="overflow-y: auto">
          <declared-route-island-page>
            <article>
              <section>
                <div data-test-id="model-response">
                  <div class="markdown">
                    <p>Paragraph under a non-overflowing wrapper with root scrolling enabled.</p>
                  </div>
                </div>
              </section>
            </article>
          </declared-route-island-page>
        </div>
      `;

      const staticWrapper = document.getElementById('static-wrapper')!;
      const wrapperScrollTo = vi.fn();
      mockLayout(staticWrapper, {
        clientHeight: 600,
        scrollHeight: 600,
        top: 0,
        height: 600,
        scrollTo: wrapperScrollTo,
      });

      const root = document.documentElement;
      const rootScrollTo = vi.fn();
      root.scrollTop = 400;
      mockLayout(root, {
        clientHeight: 1000,
        scrollHeight: 3000,
        top: -400,
        height: 3000,
        scrollTo: rootScrollTo,
      });
      Object.defineProperty(document, 'scrollingElement', {
        value: root,
        configurable: true,
      });

      const paragraph = document.querySelector<HTMLElement>('.markdown p')!;
      mockLayout(paragraph, { top: 200, height: 24 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(200, 20));

      const ok = await jumpToMessage({
        index: 0,
        total: 1,
        preview: 'Paragraph under a non-overflowing wrapper with root scrolling enabled.',
        role: 'assistant',
      });

      expect(ok).toBe(true);
      expect(wrapperScrollTo).not.toHaveBeenCalled();
      // top = 400 + 200 - 1000 * 0.28 = 320
      expect(rootScrollTo).toHaveBeenCalledWith({ top: 320, behavior: 'smooth' });
      expect(paragraph.style.outline).toContain('2px solid');
    });
  });

  describe('virtualized scroll loading and jump cancellation', () => {
    it('loads a deferred Island UI message via virtualized scrolling and restores scrollTop on miss', async () => {
      vi.useFakeTimers();

      document.body.innerHTML = `
        <div id="island-scroller" style="overflow-y: auto">
          <declared-route-island-page>
            <article id="island-article">
              <section>
                <div data-test-id="model-response">
                  <div class="markdown"><p>Latest visible message</p></div>
                </div>
              </section>
            </article>
          </declared-route-island-page>
        </div>
      `;

      const scroller = document.getElementById('island-scroller')!;
      const article = document.getElementById('island-article')!;
      let currentScrollTop = 900;
      let loadedOlder = false;

      mockLayout(scroller, { clientHeight: 500, scrollHeight: 1500 });
      Object.defineProperty(scroller, 'scrollTop', {
        get: () => currentScrollTop,
        set: (value: number) => {
          currentScrollTop = value;
          if (value === 0 && !loadedOlder) {
            loadedOlder = true;
            article.insertAdjacentHTML(
              'afterbegin',
              `
              <section>
                <div data-test-id="model-response" id="deferred-target">
                  <div class="markdown"><p>Deferred historical Island UI message loaded after scrolling</p></div>
                </div>
              </section>
            `,
            );
            Object.defineProperty(scroller, 'scrollHeight', { value: 2200, configurable: true });
          }
        },
        configurable: true,
      });

      const jumpPromise = jumpToMessage({
        messageId: 'turn-0:assistant',
        index: 0,
        total: 10,
        preview: 'Deferred historical Island UI message loaded after scrolling',
        role: 'assistant',
      });

      await vi.runAllTimersAsync();
      const found = await jumpPromise;
      expect(found).toBe(true);

      const deferredTarget = document.getElementById('deferred-target')!;
      expect(deferredTarget.scrollIntoView).toHaveBeenCalled();

      // Now verify an unfindable message restores scrollTop to initialTop and returns false.
      currentScrollTop = 450;
      const missPromise = jumpToMessage({
        messageId: 'turn-2:assistant',
        index: 2,
        total: 10,
        preview: 'Nonexistent message that never loads in transcript',
        role: 'assistant',
      });

      await vi.runAllTimersAsync();
      const missed = await missPromise;
      expect(missed).toBe(false);
      expect(currentScrollTop).toBe(450);
    });

    it('cancels an in-flight virtualized jump when a newer jumpToMessage call starts', async () => {
      vi.useFakeTimers();

      document.body.innerHTML = `
        <div id="scroller" style="overflow-y: auto">
          <declared-route-island-page>
            <article id="article">
              <section>
                <div data-test-id="model-response" id="immediate-target">
                  <div class="markdown"><p>Immediate second jump target message</p></div>
                </div>
              </section>
            </article>
          </declared-route-island-page>
        </div>
      `;

      const scroller = document.getElementById('scroller')!;
      const article = document.getElementById('article')!;
      const immediateTarget = document.getElementById('immediate-target')!;
      mockLayout(scroller, { clientHeight: 500, scrollHeight: 2000 });
      mockLayout(immediateTarget, { height: 60 });

      const firstJump = jumpToMessage({
        messageId: 'turn-0:assistant',
        index: 0,
        total: 10,
        preview: 'Slowly loading first jump target message',
        role: 'assistant',
      });

      // Advance partway through the first jump's initial 350ms sleep, then start a second jump.
      await vi.advanceTimersByTimeAsync(100);

      // Even if the first target appears in the DOM now, the superseded jump must abort.
      article.insertAdjacentHTML(
        'afterbegin',
        `
        <section>
          <div data-test-id="model-response" id="stale-target">
            <div class="markdown"><p>Slowly loading first jump target message</p></div>
          </div>
        </section>
      `,
      );
      const staleTarget = document.getElementById('stale-target')!;
      mockLayout(staleTarget, { height: 60 });

      const secondJump = jumpToMessage({
        index: 1,
        total: 2,
        preview: 'Immediate second jump target message',
        role: 'assistant',
      });

      await vi.runAllTimersAsync();

      expect(await secondJump).toBe(true);
      expect(await firstJump).toBe(false);
      expect(immediateTarget.scrollIntoView).toHaveBeenCalled();
      expect(staleTarget.scrollIntoView).not.toHaveBeenCalled();
      expect(staleTarget.style.outline).toBe('');
    });
  });

  describe('anchor jump precision and short quotes', () => {
    it('preserves normalized anchor text in findTarget when findById matches messageId', async () => {
      document.body.innerHTML = `
        <chat-window>
          <infinite-scroller class="chat-history">
            <div class="conversation-container" id="turn-note">
              <model-response>
                <message-content id="message-content-id-r_turn-note">
                  <div class="markdown">
                    <p id="p-intro">Opening summary paragraph that should not be flashed.</p>
                    <p id="p-target">Second paragraph containing the exact saved note passage.</p>
                  </div>
                </message-content>
              </model-response>
            </div>
          </infinite-scroller>
        </chat-window>
      `;

      const modelNode = document.querySelector<HTMLElement>('model-response')!;
      const introParagraph = document.getElementById('p-intro')!;
      const targetParagraph = document.getElementById('p-target')!;
      const scroller = document.querySelector<HTMLElement>(
        'chat-window infinite-scroller.chat-history',
      )!;
      const scrollToSpy = vi.fn();
      scroller.scrollTop = 100;
      mockLayout(scroller, {
        clientHeight: 600,
        scrollHeight: 2400,
        top: 0,
        height: 600,
        scrollTo: scrollToSpy,
      });
      mockLayout(modelNode, { height: 220 });
      mockLayout(introParagraph, { top: 120, height: 32 });
      mockLayout(targetParagraph, { top: 480, height: 32 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(480, 24));

      const hit = findTarget({
        messageId: 'turn-note:assistant',
        index: 0,
        total: 1,
        preview: '  Exact   Saved Note Passage  ',
        role: 'assistant',
      });
      expect(hit).toEqual({
        element: modelNode,
        text: 'exact saved note passage',
      });

      const ok = await jumpToMessage({
        messageId: 'turn-note:assistant',
        index: 0,
        total: 1,
        preview: 'exact saved note passage',
        role: 'assistant',
      });
      expect(ok).toBe(true);
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 412, behavior: 'smooth' });
      expect(targetParagraph.style.outline).toContain('2px solid');
      expect(modelNode.style.outline).toBe('');
      expect(introParagraph.style.outline).toBe('');
    });

    it('locates short saved quotes (< 16 chars) in findRange and scrolls to their block on jump', async () => {
      document.body.innerHTML = `
        <div class="conversation-container" id="turn-short">
          <model-response>
            <div class="markdown">
              <p id="p-first">First paragraph without the keyword.</p>
              <p id="p-short">Use <code>useEffect</code> or <span>OK</span> for short anchors.</p>
            </div>
          </model-response>
        </div>
      `;

      const modelNode = document.querySelector<HTMLElement>('model-response')!;
      const shortParagraph = document.getElementById('p-short')!;
      mockLayout(modelNode, { height: 140 });
      mockLayout(shortParagraph, { top: 260, height: 28 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(260, 20));

      const shortRange = findRange(modelNode, 'useEffect');
      expect(shortRange).not.toBeNull();
      expect(shortRange?.toString()).toBe('useEffect');

      const tinyRange = findRange(modelNode, 'OK');
      expect(tinyRange).not.toBeNull();
      expect(tinyRange?.toString()).toBe('OK');

      expect(findRange(modelNode, '   ')).toBeNull();

      const ok = await jumpToMessage({
        messageId: 'turn-short:assistant',
        index: 0,
        total: 1,
        preview: 'useEffect',
        role: 'assistant',
      });
      expect(ok).toBe(true);
      expect(shortParagraph.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(shortParagraph.style.outline).toContain('2px solid');
      expect(modelNode.style.outline).toBe('');
    });
  });

  describe('SKIP_TEXT_SELECTOR filtering in findRange and jumpToMessage', () => {
    it('skips Classic Angular screen-reader labels and matches visible .query-text-line text', async () => {
      document.body.innerHTML = `
        <div class="conversation-container" id="turn-classic-sr">
          <user-query>
            <span class="user-query-bubble-with-background">
              <div class="query-text">
                <h5 class="cdk-visually-hidden screen-reader-user-query-label">You said Compare caching strategies for Gemini</h5>
                <p class="query-text-line">Compare caching strategies for Gemini</p>
              </div>
            </span>
          </user-query>
        </div>
      `;

      const userQuery = document.querySelector<HTMLElement>('user-query')!;
      const hiddenLabel = document.querySelector<HTMLElement>(
        '.cdk-visually-hidden.screen-reader-user-query-label',
      )!;
      const visibleLine = document.querySelector<HTMLElement>('.query-text-line')!;
      mockLayout(userQuery, { height: 80 });
      mockLayout(hiddenLabel, { top: 100, height: 1 });
      mockLayout(visibleLine, { top: 140, height: 28 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(140, 20));

      const range = findRange(userQuery, 'Compare caching strategies');
      expect(range).not.toBeNull();
      expect(range?.toString()).toBe('Compare caching strategies');
      expect(visibleLine.contains(range!.startContainer)).toBe(true);
      expect(hiddenLabel.contains(range!.startContainer)).toBe(false);

      // Text that only exists inside the hidden screen-reader label must not match.
      expect(findRange(userQuery, 'You said')).toBeNull();

      const ok = await jumpToMessage({
        messageId: 'turn-classic-sr:user',
        index: 0,
        total: 1,
        preview: 'Compare caching strategies',
        role: 'user',
      });
      expect(ok).toBe(true);
      expect(visibleLine.style.outline).toContain('2px solid');
      expect(hiddenLabel.style.outline).toBe('');
    });

    it('skips Island UI spark-thinking-steps and outlines the visible .markdown paragraph', async () => {
      document.body.innerHTML = `
        <declared-route-island-page>
          <article>
            <section data-testid="model-response" data-turn-id="turn-island-think">
              <div data-testid="spark-thinking-steps">
                <div class="markdown">
                  <p id="p-thinking">Let me verify the retry backoff policy before answering.</p>
                </div>
              </div>
              <div class="markdown" id="visible-answer">
                <p id="p-answer">Use the retry backoff policy with jitter for transient errors.</p>
              </div>
              <div data-testid="chat-response-action-bar">
                <button type="button">Copy</button>
                <span>Export to Docs</span>
              </div>
            </section>
          </article>
        </declared-route-island-page>
      `;

      const response = document.querySelector<HTMLElement>('[data-testid="model-response"]')!;
      const thinkingBlock = document.querySelector<HTMLElement>(
        '[data-testid="spark-thinking-steps"]',
      )!;
      const thinkingParagraph = document.getElementById('p-thinking')!;
      const answerParagraph = document.getElementById('p-answer')!;
      mockLayout(response, { height: 240 });
      mockLayout(thinkingParagraph, { top: 80, height: 24 });
      mockLayout(answerParagraph, { top: 220, height: 28 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(220, 20));

      const range = findRange(response, 'retry backoff policy');
      expect(range).not.toBeNull();
      expect(range?.toString()).toBe('retry backoff policy');
      expect(answerParagraph.contains(range!.startContainer)).toBe(true);
      expect(thinkingBlock.contains(range!.startContainer)).toBe(false);

      const ok = await jumpToMessage({
        messageId: 'turn-island-think:assistant',
        index: 0,
        total: 1,
        preview: 'retry backoff policy',
        role: 'assistant',
      });
      expect(ok).toBe(true);
      expect(answerParagraph.style.outline).toContain('2px solid');
      expect(thinkingParagraph.style.outline).toBe('');
    });

    it('ignores text inside buttons, action bars, user turn actions, and collapse pills', () => {
      document.body.innerHTML = `
        <section id="chrome-root">
          <button type="button"><span>Copy response</span></button>
          <div data-testid="chat-response-action-bar">
            <span>Export to Docs</span>
          </div>
          <div data-testid="user-turn-actions">
            <span>Edit prompt</span>
          </div>
          <div data-testid="user-prompt-collapse-pill">
            <span>Show more</span>
          </div>
          <div class="markdown">
            <p id="p-visible">Copy response and Export to Docs in visible text.</p>
          </div>
        </section>
      `;

      const root = document.getElementById('chrome-root')!;
      const visibleParagraph = document.getElementById('p-visible')!;

      const copyRange = findRange(root, 'Copy response');
      expect(copyRange).not.toBeNull();
      expect(visibleParagraph.contains(copyRange!.startContainer)).toBe(true);

      const exportRange = findRange(root, 'Export to Docs');
      expect(exportRange).not.toBeNull();
      expect(visibleParagraph.contains(exportRange!.startContainer)).toBe(true);

      expect(findRange(root, 'Edit prompt')).toBeNull();
      expect(findRange(root, 'Show more')).toBeNull();

      // If the root itself matches SKIP_TEXT_SELECTOR, findRange returns null.
      const actionBar = document.querySelector<HTMLElement>(
        '[data-testid="chat-response-action-bar"]',
      )!;
      expect(findRange(actionBar, 'Export to Docs')).toBeNull();
    });
  });

  describe('block-aware findRange and passage-anchor resolution', () => {
    it('matches formatted text across inline code, strong, em, links, adjacent punctuation, and syntax spans without synthetic spaces', () => {
      document.body.innerHTML = `
        <div id="formatted-root">
          <p id="p-inline">Call <code>useEffect()</code>, check <a href="https://example.com">the docs</a>, and toggle <strong><em>strict</em></strong>-mode!</p>
          <p id="p-spaces"><span>Alpha</span> <span>Beta</span>\n\t<span>Gamma</span></p>
          <pre id="pre-code"><code><span class="kw">const</span> <span class="id">x</span><span class="op">=</span><span class="num">42</span><span class="p">;</span></code></pre>
          <p id="p-br">Line one<br />Line two</p>
          <ul>
            <li id="li-1">First item</li>
            <li id="li-2">Second item</li>
          </ul>
        </div>
      `;

      const root = document.getElementById('formatted-root')!;

      const inlineRange = findRange(
        root,
        'Call useEffect(), check the docs, and toggle strict-mode!',
      );
      expect(inlineRange).not.toBeNull();
      expect(inlineRange?.toString()).toBe(
        'Call useEffect(), check the docs, and toggle strict-mode!',
      );

      const whitespaceNodeRange = findRange(root, 'Alpha Beta Gamma');
      expect(whitespaceNodeRange).not.toBeNull();
      expect(whitespaceNodeRange?.toString()).toBe('Alpha Beta\n\tGamma');

      const syntaxRange = findRange(root, 'const x=42;');
      expect(syntaxRange).not.toBeNull();
      expect(syntaxRange?.toString()).toBe('const x=42;');

      const brRange = findRange(root, 'Line one Line two');
      expect(brRange).not.toBeNull();
      expect(brRange?.startContainer.nodeValue).toContain('Line one');
      expect(brRange?.endContainer.nodeValue).toContain('Line two');

      const crossParagraphRange = findRange(root, 'strict-mode! Alpha Beta');
      expect(crossParagraphRange).not.toBeNull();
      expect(
        document.getElementById('p-inline')!.contains(crossParagraphRange!.startContainer),
      ).toBe(true);
      expect(document.getElementById('p-spaces')!.contains(crossParagraphRange!.endContainer)).toBe(
        true,
      );

      const crossListRange = findRange(root, 'First item Second item');
      expect(crossListRange).not.toBeNull();
      expect(document.getElementById('li-1')!.contains(crossListRange!.startContainer)).toBe(true);
      expect(document.getElementById('li-2')!.contains(crossListRange!.endContainer)).toBe(true);
    });

    it('resolves short passage anchors (<= 24 chars) on Island UI positional turn IDs and scrolls to the containing block', async () => {
      document.body.innerHTML = `
        <declared-route-island-page>
          <article>
            <section>
              <div data-test-id="user-query">
                <div data-test-id="user-prompt-content"><p>How do I fix ERR_TIMEOUT?</p></div>
              </div>
              <div data-test-id="model-response">
                <div class="markdown">
                  <p id="p-turn1-intro">Here is the first explanation.</p>
                  <p id="p-turn1-anchor">Handle <code>ERR_TIMEOUT</code> with exponential backoff.</p>
                </div>
              </div>
            </section>
            <section>
              <div data-test-id="user-query">
                <div data-test-id="user-prompt-content"><p>Another question</p></div>
              </div>
              <div data-test-id="model-response">
                <div class="markdown">
                  <p id="p-turn3-anchor">Another mention of <code>ERR_TIMEOUT</code> later in the thread.</p>
                </div>
              </div>
            </section>
          </article>
        </declared-route-island-page>
      `;

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      const turn1AnchorP = document.getElementById('p-turn1-anchor')!;
      const turn3AnchorP = document.getElementById('p-turn3-anchor')!;
      responses.forEach((el) => mockLayout(el, { height: 120 }));
      mockLayout(turn1AnchorP, { top: 200, height: 28 });
      mockLayout(turn3AnchorP, { top: 500, height: 28 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(200, 20));

      // Positional turn ID turn-1:assistant contains ERR_TIMEOUT -> verified directly and preserves text.
      const hit = findTarget({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'ERR_TIMEOUT',
        role: 'assistant',
        passageAnchor: true,
      });
      expect(hit).toEqual({
        element: responses[0],
        text: 'err_timeout',
      });

      const ok = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'ERR_TIMEOUT',
        role: 'assistant',
        passageAnchor: true,
      });
      expect(ok).toBe(true);
      expect(turn1AnchorP.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(turn1AnchorP.style.outline).toContain('2px solid');
      expect(responses[0]!.style.outline).toBe('');

      // Even without passageAnchor, verifying positional turn-1:assistant against
      // a short preview resolves the node and preserves normalized anchor text.
      const implicitAnchorHit = findTarget({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'ERR_TIMEOUT',
        role: 'assistant',
      });
      expect(implicitAnchorHit).toEqual({
        element: responses[0],
        text: 'err_timeout',
      });

      // A positional turn ID with a short preview absent from the DOM is still rejected.
      const missingShortHit = findTarget({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 4,
        preview: 'ERR_NOT_FOUND',
        role: 'assistant',
      });
      expect(missingShortHit).toBeNull();
    });

    it('falls back to substring matching with role and proximity disambiguation for drifted short anchors even without passageAnchor', async () => {
      renderIslandTurn('Prepended prompt', 'Prepended reply without the target symbol.');
      renderIslandTurn(
        'Short user mention of useMemo',
        'First assistant reply mentioning useMemo inside a longer explanation.',
      );
      renderIslandTurn(
        'Later question',
        'Second assistant reply also mentioning useMemo inside another explanation.',
      );

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');
      const paragraphs = document.querySelectorAll<HTMLElement>(
        '[data-test-id="model-response"] .markdown p',
      );
      responses.forEach((el) => mockLayout(el, { height: 80 }));
      paragraphs.forEach((el, i) => mockLayout(el, { top: 100 + i * 100, height: 24 }));
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(300, 20));

      // Positional turn-1:assistant drifted (no longer contains useMemo), so findByText
      // disambiguates the two matching assistant replies by proximity and preserves text.
      const hit = findTarget({
        messageId: 'turn-1:assistant',
        index: 5,
        total: 6,
        preview: 'useMemo',
        role: 'assistant',
      });
      expect(hit).toEqual({
        element: responses[2],
        text: 'usememo',
      });

      const ok = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 5,
        total: 6,
        preview: 'useMemo',
        role: 'assistant',
      });
      expect(ok).toBe(true);
      expect(paragraphs[2]!.scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'smooth',
      });
      expect(paragraphs[2]!.style.outline).toContain('2px solid');
      expect(responses[0]!.scrollIntoView).not.toHaveBeenCalled();

      // When a short anchor is absent from the mounted DOM, drifted positional turn returns false.
      const missed = await jumpToMessage({
        messageId: 'turn-1:assistant',
        index: 1,
        total: 6,
        preview: 'useImperativeHandle',
        role: 'assistant',
      });
      expect(missed).toBe(false);
      expect(responses[0]!.scrollIntoView).not.toHaveBeenCalled();
    });

    it('prioritizes exact full-message match over substring match for short previews and keeps uniqueOnly strict', () => {
      document.body.insertAdjacentHTML('beforeend', '<div data-turn-id="stable-marker"></div>');
      renderIslandTurn('Prompt 1', 'This longer reply mentions retry backoff.');
      renderIslandTurn('Prompt 2', 'retry');

      const responses = document.querySelectorAll<HTMLElement>('[data-test-id="model-response"]');

      // Without uniqueOnly, exact full-message match wins over the earlier substring match.
      const exactFirst = findTarget({
        index: 1,
        total: 4,
        preview: 'retry',
        role: 'assistant',
      });
      expect(exactFirst).toEqual({
        element: responses[1],
        text: undefined,
      });

      // With uniqueOnly (missing stable ID while ID attributes exist in DOM),
      // a short preview that only appears as a substring is rejected.
      const strictMiss = findTarget({
        messageId: 'missing-stable-id:assistant',
        index: 1,
        total: 4,
        preview: 'backoff',
        role: 'assistant',
      });
      expect(strictMiss).toBeNull();
    });
  });
});
