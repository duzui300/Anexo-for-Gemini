const mountedNodes = new Set<HTMLElement>();

export function createDomRect(rect: Partial<DOMRect> = {}): DOMRect {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  const width = rect.width ?? 0;
  const height = rect.height ?? 0;
  const right = rect.right ?? left + width;
  const bottom = rect.bottom ?? top + height;
  const x = rect.x ?? left;
  const y = rect.y ?? top;
  return {
    x,
    y,
    left,
    top,
    right,
    bottom,
    width,
    height,
    toJSON: () => ({ x, y, left, top, right, bottom, width, height }),
  };
}

export function mockBoundingRect(target: Element | Range, rect: Partial<DOMRect>): DOMRect {
  const domRect = createDomRect(rect);
  Object.defineProperty(target, 'getBoundingClientRect', {
    value: () => domRect,
    writable: true,
    configurable: true,
  });
  return domRect;
}

export interface ComposerFixtureOptions {
  text?: string;
  rect?: Partial<DOMRect>;
  variant?: 'quill' | 'contenteditable';
}

export interface ComposerFixture {
  root: HTMLElement;
  composer: HTMLElement;
  setText: (text: string) => void;
  setRect: (rect: Partial<DOMRect>) => void;
  setCaretAtEnd: () => void;
  cleanup: () => void;
}

export function mountComposerFixture(options: ComposerFixtureOptions = {}): ComposerFixture {
  const root = document.createElement('input-area-v2');
  const rich = document.createElement('rich-textarea');
  const composer = document.createElement('div');
  if ((options.variant ?? 'quill') === 'quill') {
    composer.className = 'ql-editor';
  }
  composer.setAttribute('contenteditable', 'true');
  composer.setAttribute('role', 'textbox');
  composer.tabIndex = 0;

  const setText = (text: string) => {
    composer.textContent = text;
    Object.defineProperty(composer, 'innerText', {
      value: text,
      writable: true,
      configurable: true,
    });
  };

  setText(options.text ?? '');

  const setRect = (rect: Partial<DOMRect>) => {
    mockBoundingRect(composer, rect);
  };

  setRect(options.rect ?? { left: 120, top: 500, width: 640, height: 48 });

  const setCaretAtEnd = () => {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  rich.appendChild(composer);
  root.appendChild(rich);
  document.body.appendChild(root);
  mountedNodes.add(root);

  const cleanup = () => {
    root.remove();
    mountedNodes.delete(root);
  };

  return { root, composer, setText, setRect, setCaretAtEnd, cleanup };
}

export interface MessageFixtureOptions {
  containerId?: string;
  role?: 'user' | 'assistant';
  text: string;
  messageId?: string;
  useDataTestId?: boolean;
}

export interface MessageFixture {
  container: HTMLElement;
  messageNode: HTMLElement;
  textNode: Text;
  cleanup: () => void;
}

export function mountMessageFixture(options: MessageFixtureOptions): MessageFixture {
  const role = options.role ?? 'assistant';
  const container = document.createElement('div');
  container.className = 'conversation-container';
  if (options.containerId) {
    container.id = options.containerId;
  }

  let messageNode: HTMLElement;
  if (options.useDataTestId) {
    messageNode = document.createElement('div');
    messageNode.setAttribute('data-test-id', role === 'user' ? 'user-query' : 'model-response');
  } else {
    messageNode = document.createElement(role === 'user' ? 'user-query' : 'model-response');
  }

  if (options.messageId) {
    messageNode.setAttribute('data-message-id', options.messageId);
  }

  let textNode: Text;
  if (role === 'user') {
    const line = document.createElement('p');
    line.className = 'query-text-line';
    textNode = document.createTextNode(options.text);
    line.appendChild(textNode);
    messageNode.appendChild(line);
  } else {
    const content = document.createElement('message-content');
    const markdown = document.createElement('div');
    markdown.className = 'markdown';
    const paragraph = document.createElement('p');
    textNode = document.createTextNode(options.text);
    paragraph.appendChild(textNode);
    markdown.appendChild(paragraph);
    content.appendChild(markdown);
    messageNode.appendChild(content);
  }

  container.appendChild(messageNode);
  document.body.appendChild(container);
  mountedNodes.add(container);

  const cleanup = () => {
    container.remove();
    mountedNodes.delete(container);
  };

  return { container, messageNode, textNode, cleanup };
}

export function selectTextInNode(
  textNode: Text,
  start: number,
  end: number,
  rect: Partial<DOMRect> = { left: 200, top: 180, width: 120, height: 20 },
): Range {
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  mockBoundingRect(range, rect);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return range;
}

export function resetDomFixtures(): void {
  window.getSelection()?.removeAllRanges();
  for (const node of mountedNodes) {
    node.remove();
  }
  mountedNodes.clear();
  history.replaceState({}, '', '/app');
}
