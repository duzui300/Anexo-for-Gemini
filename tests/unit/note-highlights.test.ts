import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createNoteHighlightController,
  NOTE_HIGHLIGHT_NAME,
  NOTE_HIGHLIGHT_STYLE_ID,
  supportsCssHighlights,
} from '@/app/note-highlights';
import type { Note } from '@/data/schema';

class FakeHighlight {
  ranges: AbstractRange[];
  constructor(...ranges: AbstractRange[]) {
    this.ranges = ranges;
  }
}

function makeNote(overrides: Partial<Note> & { id: string; conversationId: string }): Note {
  return {
    messageId: 'turn-100:assistant',
    messageIndex: 0,
    role: 'assistant',
    anchorText: 'highlighted passage',
    text: 'Saved note body',
    conversationTitle: 'Test chat',
    createdAt: 1000,
    updatedAt: 1000,
    orphaned: false,
    ...overrides,
  };
}

function renderClassicReply(containerId: string, bodyHtml: string): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <div class="conversation-container" id="${containerId}">
      <model-response>
        <message-content id="message-content-id-r_${containerId}">
          <div class="markdown">${bodyHtml}</div>
        </message-content>
      </model-response>
    </div>
  `,
  );
}

describe('note-highlights', () => {
  const originalCss = globalThis.CSS;
  const originalHighlight = (window as unknown as Record<string, unknown>).Highlight;
  let registry: Map<string, FakeHighlight>;

  function installCssHighlightMocks(): void {
    registry = new Map<string, FakeHighlight>();
    const cssObj = (globalThis.CSS ?? {}) as unknown as Record<string, unknown>;
    Object.defineProperty(globalThis, 'CSS', {
      value: { ...cssObj, highlights: registry },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'Highlight', {
      value: FakeHighlight,
      configurable: true,
      writable: true,
    });
  }

  function removeCssHighlightMocks(): void {
    if (originalCss === undefined) {
      delete (globalThis as unknown as Record<string, unknown>).CSS;
    } else {
      Object.defineProperty(globalThis, 'CSS', {
        value: originalCss,
        configurable: true,
        writable: true,
      });
    }
    if (originalHighlight === undefined) {
      delete (window as unknown as Record<string, unknown>).Highlight;
    } else {
      Object.defineProperty(window, 'Highlight', {
        value: originalHighlight,
        configurable: true,
        writable: true,
      });
    }
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    removeCssHighlightMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    removeCssHighlightMocks();
  });

  it('falls back cleanly without errors or style injection when CSS.highlights or Highlight is absent', () => {
    renderClassicReply('turn-100', '<p>This has a highlighted passage inside.</p>');
    expect(supportsCssHighlights()).toBe(false);

    const controller = createNoteHighlightController();
    controller.setTheme('dark');
    controller.sync({
      conversationId: 'conv-1',
      notes: { n1: makeNote({ id: 'n1', conversationId: 'conv-1' }) },
      enabled: true,
    });
    controller.scheduleRefresh(100);
    controller.refresh();
    controller.clear();
    controller.destroy();

    expect(document.getElementById(NOTE_HIGHLIGHT_STYLE_ID)).toBeNull();
    expect(document.querySelector('mark')).toBeNull();
  });

  it('registers named CSS Highlight ranges for active conversation notes without mutating message DOM', () => {
    installCssHighlightMocks();
    expect(supportsCssHighlights()).toBe(true);

    renderClassicReply(
      'turn-100',
      '<p>First paragraph with a <strong>short</strong> anchor and a highlighted passage.</p>',
    );
    const originalMarkup = document.querySelector('.markdown')!.innerHTML;

    const controller = createNoteHighlightController();
    controller.setTheme('light');
    controller.sync({
      conversationId: 'conv-1',
      notes: {
        n1: makeNote({
          id: 'n1',
          conversationId: 'conv-1',
          anchorText: 'highlighted passage',
        }),
        n2: makeNote({
          id: 'n2',
          conversationId: 'conv-1',
          anchorText: 'short',
        }),
        n3: makeNote({
          id: 'n3',
          conversationId: 'conv-other',
          anchorText: 'First paragraph',
        }),
        n4: makeNote({
          id: 'n4',
          conversationId: 'conv-1',
          anchorText: null,
        }),
      },
      enabled: true,
    });

    const registered = registry.get(NOTE_HIGHLIGHT_NAME);
    expect(registered).toBeInstanceOf(FakeHighlight);
    expect(registered?.ranges).toHaveLength(2);
    expect(registered?.ranges.map((r) => (r as Range).toString())).toEqual([
      'highlighted passage',
      'short',
    ]);

    // Host document style rule matches light theme and message DOM is untouched.
    const style = document.getElementById(NOTE_HIGHLIGHT_STYLE_ID) as HTMLStyleElement;
    expect(style).not.toBeNull();
    expect(style.dataset.axTheme).toBe('light');
    expect(style.textContent).toContain(`::highlight(${NOTE_HIGHLIGHT_NAME})`);
    expect(style.textContent).toContain('rgba(253, 214, 99, 0.42)');
    expect(document.querySelector('.markdown')!.innerHTML).toBe(originalMarkup);

    // Switching to dark theme updates the injected stylesheet rule.
    controller.setTheme('dark');
    expect(style.dataset.axTheme).toBe('dark');
    expect(style.textContent).toContain('rgba(253, 214, 99, 0.26)');

    controller.destroy();
    expect(registry.has(NOTE_HIGHLIGHT_NAME)).toBe(false);
    expect(document.getElementById(NOTE_HIGHLIGHT_STYLE_ID)).toBeNull();
  });

  it('refreshes on note add/edit/delete/undo and clears on disable, navigation, or empty notes', () => {
    installCssHighlightMocks();
    renderClassicReply('turn-100', '<p>Alpha passage and Beta passage in one reply.</p>');

    const controller = createNoteHighlightController();
    const noteA = makeNote({ id: 'a', conversationId: 'conv-1', anchorText: 'Alpha passage' });
    const noteB = makeNote({ id: 'b', conversationId: 'conv-1', anchorText: 'Beta passage' });

    // Add first note
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(1);

    // Add second note
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA, b: noteB }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(2);

    // Delete second note
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(1);

    // Undo deletion restores both ranges
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA, b: noteB }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(2);

    // Disabling notes in settings clears the registered highlight
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA, b: noteB }, enabled: false });
    expect(registry.has(NOTE_HIGHLIGHT_NAME)).toBe(false);

    // Re-enabling restores highlights
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA, b: noteB }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(2);

    // Navigating away (conversationId === null) clears highlights
    controller.sync({ conversationId: null, notes: { a: noteA, b: noteB }, enabled: true });
    expect(registry.has(NOTE_HIGHLIGHT_NAME)).toBe(false);

    // Switching to another conversation with no notes clears highlights
    controller.sync({ conversationId: 'conv-2', notes: { a: noteA, b: noteB }, enabled: true });
    expect(registry.has(NOTE_HIGHLIGHT_NAME)).toBe(false);

    // Back to conv-1, then removing the last note clears highlights
    controller.sync({ conversationId: 'conv-1', notes: { a: noteA }, enabled: true });
    expect(registry.get(NOTE_HIGHLIGHT_NAME)?.ranges).toHaveLength(1);
    controller.sync({ conversationId: 'conv-1', notes: {}, enabled: true });
    expect(registry.has(NOTE_HIGHLIGHT_NAME)).toBe(false);

    controller.destroy();
  });

  it('debounces scheduled DOM refreshes and detects detached ranges after message re-render', () => {
    vi.useFakeTimers();
    installCssHighlightMocks();
    renderClassicReply('turn-100', '<p>Original streaming passage to highlight.</p>');

    const controller = createNoteHighlightController();
    const note = makeNote({
      id: 'n1',
      conversationId: 'conv-1',
      anchorText: 'streaming passage',
    });
    controller.sync({ conversationId: 'conv-1', notes: { n1: note }, enabled: true });
    expect(controller.hasDetachedRanges()).toBe(false);

    // Simulate Gemini re-rendering the message subtree with fresh text nodes
    const markdown = document.querySelector('.markdown')!;
    markdown.innerHTML = '<p>Original streaming passage to highlight.</p>';
    expect(controller.hasDetachedRanges()).toBe(true);

    const setSpy = vi.spyOn(registry, 'set');
    controller.scheduleRefresh(200);
    controller.scheduleRefresh(200);
    controller.scheduleRefresh(200);
    expect(setSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(controller.hasDetachedRanges()).toBe(false);
    expect((registry.get(NOTE_HIGHLIGHT_NAME)?.ranges[0] as Range).toString()).toBe(
      'streaming passage',
    );

    controller.destroy();
  });

  it('binds CSS Custom Highlight ranges to visible .query-text-line text on Classic Angular user prompts', () => {
    installCssHighlightMocks();
    document.body.innerHTML = `
      <div class="conversation-container" id="turn-user-1">
        <user-query>
          <span class="user-query-bubble-with-background">
            <div class="query-text">
              <h5 class="cdk-visually-hidden screen-reader-user-query-label">You said Explain event loop microtasks</h5>
              <p class="query-text-line">Explain event loop microtasks</p>
            </div>
          </span>
        </user-query>
      </div>
    `;

    const hiddenLabel = document.querySelector<HTMLElement>(
      '.cdk-visually-hidden.screen-reader-user-query-label',
    )!;
    const visibleLine = document.querySelector<HTMLElement>('.query-text-line')!;
    const originalMarkup = document.querySelector('user-query')!.innerHTML;

    const controller = createNoteHighlightController();
    controller.sync({
      conversationId: 'conv-1',
      notes: {
        n1: makeNote({
          id: 'n1',
          conversationId: 'conv-1',
          messageId: 'turn-user-1:user',
          messageIndex: 0,
          role: 'user',
          anchorText: 'event loop microtasks',
        }),
      },
      enabled: true,
    });

    const registered = registry.get(NOTE_HIGHLIGHT_NAME);
    expect(registered?.ranges).toHaveLength(1);
    const range = registered?.ranges[0] as Range;
    expect(range.toString()).toBe('event loop microtasks');
    expect(visibleLine.contains(range.startContainer)).toBe(true);
    expect(hiddenLabel.contains(range.startContainer)).toBe(false);
    expect(document.querySelector('user-query')!.innerHTML).toBe(originalMarkup);

    controller.destroy();
  });

  it('binds CSS Custom Highlight ranges to visible .markdown text on Island UI responses', () => {
    installCssHighlightMocks();
    document.body.innerHTML = `
      <declared-route-island-page>
        <article>
          <section data-testid="model-response" data-turn-id="turn-island-1">
            <div data-testid="spark-thinking-steps">
              <div class="markdown">
                <p>Thinking: mention structured cloning limits first.</p>
              </div>
            </div>
            <div class="markdown" id="visible-markdown">
              <p>Final answer: structured cloning limits apply to functions and DOM nodes.</p>
            </div>
            <div data-testid="chat-response-action-bar">
              <button type="button">Copy</button>
              <span>structured cloning limits</span>
            </div>
          </section>
        </article>
      </declared-route-island-page>
    `;

    const thinkingSteps = document.querySelector<HTMLElement>(
      '[data-testid="spark-thinking-steps"]',
    )!;
    const visibleMarkdown = document.getElementById('visible-markdown')!;
    const actionBar = document.querySelector<HTMLElement>(
      '[data-testid="chat-response-action-bar"]',
    )!;

    const controller = createNoteHighlightController();
    controller.sync({
      conversationId: 'conv-1',
      notes: {
        n1: makeNote({
          id: 'n1',
          conversationId: 'conv-1',
          messageId: 'turn-island-1:assistant',
          messageIndex: 0,
          role: 'assistant',
          anchorText: 'structured cloning limits',
        }),
      },
      enabled: true,
    });

    const registered = registry.get(NOTE_HIGHLIGHT_NAME);
    expect(registered?.ranges).toHaveLength(1);
    const range = registered?.ranges[0] as Range;
    expect(range.toString()).toBe('structured cloning limits');
    expect(visibleMarkdown.contains(range.startContainer)).toBe(true);
    expect(thinkingSteps.contains(range.startContainer)).toBe(false);
    expect(actionBar.contains(range.startContainer)).toBe(false);

    controller.destroy();
  });

  it('highlights notes spanning inline formatting and short anchors on Classic and Island UI fixtures', () => {
    installCssHighlightMocks();

    // Classic fixture with inline code, bold, link, punctuation, and syntax-highlighted code block.
    renderClassicReply(
      'turn-formatted',
      `
      <p>Use <code>createRoot()</code>, read <a href="https://react.dev">the guide</a>, and enable <strong>strict</strong>-mode.</p>
      <pre><code><span class="kw">const</span> <span class="id">n</span><span class="op">=</span><span class="num">1</span><span class="p">;</span></code></pre>
      `,
    );

    const classicController = createNoteHighlightController();
    classicController.sync({
      conversationId: 'conv-classic',
      notes: {
        n1: makeNote({
          id: 'n1',
          conversationId: 'conv-classic',
          messageId: 'turn-formatted:assistant',
          anchorText: 'Use createRoot(), read the guide, and enable strict-mode.',
        }),
        n2: makeNote({
          id: 'n2',
          conversationId: 'conv-classic',
          messageId: 'turn-formatted:assistant',
          anchorText: 'const n=1;',
        }),
      },
      enabled: true,
    });

    const classicHighlight = registry.get(NOTE_HIGHLIGHT_NAME);
    expect(classicHighlight?.ranges).toHaveLength(2);
    expect(classicHighlight?.ranges.map((r) => (r as Range).toString())).toEqual([
      'Use createRoot(), read the guide, and enable strict-mode.',
      'const n=1;',
    ]);
    classicController.destroy();

    // Island UI fixture with positional turn IDs (no container/attribute IDs) and short <= 24 char anchors.
    document.body.innerHTML = `
      <declared-route-island-page>
        <article>
          <section>
            <div data-test-id="user-query">
              <div data-test-id="user-prompt-content"><p>Explain AbortController</p></div>
            </div>
            <div data-test-id="model-response">
              <div class="markdown">
                <p>Pass <code>signal</code> from <strong>AbortController</strong>.signal to cancel fetches.</p>
              </div>
            </div>
          </section>
        </article>
      </declared-route-island-page>
    `;

    const islandController = createNoteHighlightController();
    islandController.sync({
      conversationId: 'conv-island',
      notes: {
        nShort: makeNote({
          id: 'nShort',
          conversationId: 'conv-island',
          messageId: 'turn-1:assistant',
          messageIndex: 1,
          role: 'assistant',
          anchorText: 'AbortController.signal',
        }),
        nTiny: makeNote({
          id: 'nTiny',
          conversationId: 'conv-island',
          messageId: 'turn-1:assistant',
          messageIndex: 1,
          role: 'assistant',
          anchorText: 'signal',
        }),
      },
      enabled: true,
    });

    const islandHighlight = registry.get(NOTE_HIGHLIGHT_NAME);
    expect(islandHighlight?.ranges).toHaveLength(2);
    expect(islandHighlight?.ranges.map((r) => (r as Range).toString())).toEqual([
      'AbortController.signal',
      'signal',
    ]);
    islandController.destroy();
  });
});
