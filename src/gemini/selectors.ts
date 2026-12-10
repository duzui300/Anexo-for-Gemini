const COMPOSER_SELECTORS = [
  'rich-textarea .ql-editor[contenteditable="true"][role="textbox"]',
  'rich-textarea [contenteditable="true"][role="textbox"]',
  '.ql-editor[contenteditable="true"][role="textbox"]',
  '[contenteditable="true"][role="textbox"]',
];

const SEND_SELECTORS = [
  'input-area-v2 button.send-button',
  'button.send-button',
  'button:has(mat-icon[fonticon="send"])',
  'button[aria-label="Send message"]',
  'button[aria-label*="Send message" i]',
];

const STOP_SELECTORS = [
  'input-area-v2 button.stop',
  'button:has(mat-icon[fonticon="stop"])',
  'button[aria-label="Stop response"]',
  'button[aria-label*="Stop response" i]',
];

const MESSAGE_SELECTOR = 'user-query, model-response';

export function isVisible(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * First matching element, preferring one that is laid out. jsdom has no layout,
 * so a present-but-zero-rect element is still returned as a fallback.
 */
function firstVisible(selectors: string[], root: ParentNode = document): HTMLElement | null {
  let first: HTMLElement | null = null;
  for (const selector of selectors) {
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      if (!first) first = element;
      if (isVisible(element)) return element;
    }
  }
  return first;
}

export function getComposer(): HTMLElement | null {
  return firstVisible(COMPOSER_SELECTORS);
}

export function getSendButton(): HTMLElement | null {
  return firstVisible(SEND_SELECTORS);
}

export function getStopButton(): HTMLElement | null {
  return firstVisible(STOP_SELECTORS);
}

export type SidebarDock = 'history' | 'nav';

export interface SidebarMount {
  parent: HTMLElement;
  /** Insert immediately after this element; null means prepend. */
  after: Element | null;
  dock: SidebarDock;
}

/**
 * Gemini renders its conversation history inside `bard-sidenav`. Signed-out
 * sessions still have the sidenav shell but no history anchors.
 */
export function getSidebarMount(): SidebarMount | null {
  const sidenav = document.querySelector<HTMLElement>('bard-sidenav');
  if (!sidenav) return null;
  const history = sidenav.querySelector<HTMLElement>('.chat-history') ?? sidenav;
  return { parent: history, after: null, dock: 'history' };
}

export function getHistoryRoot(): HTMLElement | null {
  return getSidebarMount()?.parent ?? null;
}

function decodeId(raw: string): string | null {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return id.length > 0 ? id : null;
}

/**
 * Gemini conversation URLs are `/app/<id>`, `/u/<n>/app/<id>`, or
 * `/gem/<gemId>/<id>` (with optional `/u/<n>` prefix). `/app` and `/app/` are new chats.
 */
export function getConversationId(url: string = location.href): string | null {
  try {
    const base = typeof location === 'undefined' ? 'https://gemini.google.com/' : location.href;
    const parsed = new URL(url, base);
    const match = parsed.pathname.match(
      /^(?:\/u\/\d+)?\/(?:app\/([^/]+)|gem\/[^/]+\/([^/]+))\/?$/,
    );
    const raw = match?.[1] ?? match?.[2];
    return raw ? decodeId(raw) : null;
  } catch {
    return null;
  }
}

export function getMessageNodes(root: ParentNode = document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR));
}

export function getMessageRole(element: Element): string | null {
  if (element.tagName === 'USER-QUERY') return 'user';
  if (element.tagName === 'MODEL-RESPONSE') return 'assistant';
  if (element.closest('user-query')) return 'user';
  if (element.closest('model-response')) return 'assistant';
  return null;
}

/** The rendered assistant Markdown for a `model-response` (or its descendants). */
export function getAssistantContent(node: Element): HTMLElement | null {
  if (node.matches('message-content')) {
    return node.querySelector<HTMLElement>('.markdown') ?? (node as HTMLElement);
  }
  const scoped = node.querySelector<HTMLElement>('message-content .markdown');
  if (scoped) return scoped;
  if (node.matches('.markdown')) return node as HTMLElement;
  return (
    node.querySelector<HTMLElement>('.markdown') ??
    node.querySelector<HTMLElement>('message-content')
  );
}

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'PRE',
  'BLOCKQUOTE',
  'TR',
]);

function extractBlockText(root: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? '';
      if (value) parts.push(value);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (
      el.matches(
        '.cdk-visually-hidden, .screen-reader-user-query-label, .screen-reader-model-response-label, button',
      )
    ) {
      return;
    }
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    const isBlock = BLOCK_TAGS.has(el.tagName);
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith('\n')) {
      parts.push('\n');
    }
    for (const child of el.childNodes) walk(child);
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith('\n')) {
      parts.push('\n');
    }
  };
  walk(root);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * User text lives in `.query-text-line` paragraphs. The `h5` screen-reader
 * label ("You said ...") must never be included in captured context.
 */
export function getMessageText(node: Element): string {
  const role = getMessageRole(node);
  if (role === 'assistant') {
    const content = getAssistantContent(node);
    if (!content) return '';
    return extractBlockText(content);
  }

  if (role === 'user') {
    const lines = Array.from(node.querySelectorAll<HTMLElement>('.query-text-line'))
      .map((line) => (line.textContent ?? '').trim())
      .filter((text) => text.length > 0);
    if (lines.length > 0) return lines.join('\n');

    const queryText = node.querySelector<HTMLElement>('.query-text') ?? node;
    const clone = queryText.cloneNode(true) as HTMLElement;
    for (const hidden of clone.querySelectorAll(
      '.cdk-visually-hidden, .screen-reader-user-query-label, .screen-reader-model-response-label',
    )) {
      hidden.remove();
    }
    return (clone.textContent ?? '').trim();
  }

  return (node.textContent ?? '').trim();
}

function containerOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>('.conversation-container');
}

function roleTag(role: string | null): string | null {
  if (role === 'user') return 'user-query';
  if (role === 'assistant') return 'model-response';
  return null;
}

/**
 * `<containerId>:user` or `<containerId>:assistant`. Assistant messages fall
 * back to the `message-content` element id when the turn container has no id.
 */
export function getMessageId(element: Element): string | null {
  const role = getMessageRole(element);
  if (!role) return null;

  const container = containerOf(element);
  const containerId = container?.id?.trim();
  if (containerId) return `${containerId}:${role}`;

  if (role === 'assistant') {
    const content =
      element.tagName === 'MESSAGE-CONTENT'
        ? (element as HTMLElement)
        : (element.querySelector<HTMLElement>('message-content[id]') ??
          element.closest<HTMLElement>('message-content[id]'));
    const id = content?.id?.trim();
    if (id) return id;
  }

  return null;
}

/** Resolve a message id produced by `getMessageId` back to its DOM node. */
export function getMessageElement(messageId: string): HTMLElement | null {
  const match = messageId.match(/^(.+):(user|assistant)$/);
  if (match?.[1] && match[2]) {
    const container = document.getElementById(match[1]);
    const tag = roleTag(match[2]);
    if (container && tag) {
      if (container.matches(tag)) return container;
      const node = container.querySelector<HTMLElement>(tag);
      if (node) return node;
    }
  }

  const byId = document.getElementById(messageId);
  if (byId) return byId;
  return null;
}

/** Zero-based turn index: the position of the enclosing conversation container. */
export function getTurnIndex(element: Element): number | null {
  const container = containerOf(element);
  if (!container) return null;
  const containers = Array.from(document.querySelectorAll<HTMLElement>('.conversation-container'));
  const index = containers.indexOf(container);
  return index >= 0 ? index : null;
}

export interface Capabilities {
  sidebar: boolean;
  composer: boolean;
  messageIds: boolean;
  timestamps: boolean;
  toolbar: boolean;
  streaming: boolean;
  historyApi: boolean;
  assistantContent: boolean;
  nativeMutations: boolean;
}

export function probeCapabilities(): Capabilities {
  const messageNodes = getMessageNodes();
  return {
    sidebar: document.querySelector('bard-sidenav') !== null,
    composer: getComposer() !== null,
    messageIds: messageNodes.some((node) => getMessageId(node) !== null),
    timestamps: false,
    toolbar: false,
    streaming: getStopButton() !== null,
    historyApi: false,
    assistantContent: messageNodes.some((node) => getAssistantContent(node) !== null),
    nativeMutations: false,
  };
}

/**
 * Gemini's DOM is read-only for this adapter. Conversation mutations (rename,
 * archive, star, delete) are not available, so the UI must gate those actions.
 */
export function hasNativeConversationActions(): false {
  return false;
}
