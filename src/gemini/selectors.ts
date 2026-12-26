import type { ConversationRouteKind } from '@/types/conversation';
import { getParsedHistoryRows } from './history-status';

const COMPOSER_REGION_SELECTORS = [
  'input-area-v2',
  '[data-test-id="input-area"]',
  '[data-testid="input-area"]',
  '[data-test-id="composer"]',
  '[data-testid="composer"]',
  '[data-test-id="prompt-input"]',
  '[data-testid="prompt-input"]',
  'form',
  'footer',
] as const;

const COMPOSER_REGION_SELECTOR = COMPOSER_REGION_SELECTORS.join(', ');

const COMPOSER_SELECTORS = [
  'rich-textarea .ql-editor[contenteditable="true"][role="textbox"]',
  'rich-textarea [contenteditable="true"][role="textbox"]',
  '.ql-editor[contenteditable="true"][role="textbox"]',
  'input-area-v2 [contenteditable="true"][role="textbox"]',
  '[data-test-id="input-area"] [contenteditable="true"][role="textbox"]',
  '[data-testid="input-area"] [contenteditable="true"][role="textbox"]',
  '[data-test-id="composer"] [contenteditable="true"][role="textbox"]',
  '[data-testid="composer"] [contenteditable="true"][role="textbox"]',
  '[data-test-id="prompt-input"] [contenteditable="true"][role="textbox"]',
  '[data-testid="prompt-input"] [contenteditable="true"][role="textbox"]',
  'form [contenteditable="true"][role="textbox"]',
  'footer [contenteditable="true"][role="textbox"]',
  '[data-lexical-editor="true"][contenteditable="true"]',
  '[contenteditable="true"][role="textbox"]',
];

const PRIMARY_SEND_SELECTORS = [
  'input-area-v2 button.send-button',
  'button.send-button',
  'button:has(mat-icon[fonticon="send"])',
];

const SCOPED_SEND_SELECTORS = [
  'button[data-test-id="send-button"]',
  'button[data-testid="send-button"]',
  'button[data-test-id="submit-button"]',
  'button[data-testid="submit-button"]',
  'button[data-test-id*="send" i]',
  'button[data-testid*="send" i]',
  'button[type="submit"]',
  'button.submit',
  'button:has([data-icon="send"])',
  'button:has([data-mat-icon-name="send"])',
];

const FALLBACK_SEND_SELECTORS = [
  'button[data-test-id="send-button"]',
  'button[data-testid="send-button"]',
  'button[aria-label="Send message"]',
  'button[aria-label*="Send message" i]',
];

const PRIMARY_STOP_SELECTORS = [
  'input-area-v2 button.stop',
  'button:has(mat-icon[fonticon="stop"])',
];

const SCOPED_STOP_SELECTORS = [
  'button.stop',
  'button.stop-button',
  'button[data-test-id="stop-button"]',
  'button[data-testid="stop-button"]',
  'button[data-test-id="stop-response"]',
  'button[data-testid="stop-response"]',
  'button[data-test-id*="stop" i]',
  'button[data-testid*="stop" i]',
  'button[data-action="stop"]',
  'button:has([data-icon="stop"])',
  'button:has([data-mat-icon-name="stop"])',
  'button:has(.stop-icon)',
];

const FALLBACK_STOP_SELECTORS = [
  'button[data-test-id="stop-button"]',
  'button[data-testid="stop-button"]',
  'button[data-test-id="stop-response"]',
  'button[data-testid="stop-response"]',
  'button[aria-label="Stop response"]',
  'button[aria-label*="Stop response" i]',
];

const STOP_BUTTON_HINT_SELECTOR = [
  'button.stop',
  'button.stop-button',
  'button[data-test-id*="stop" i]',
  'button[data-testid*="stop" i]',
  'button[data-action="stop"]',
  'button:has(mat-icon[fonticon="stop"])',
  'button:has([data-icon="stop"])',
  'button:has([data-mat-icon-name="stop"])',
  'button:has(.stop-icon)',
].join(', ');

export const USER_MESSAGE_SELECTOR =
  'user-query, [data-test-id="user-query"], [data-testid="user-query"]';
export const MODEL_MESSAGE_SELECTOR =
  'model-response, [data-test-id="model-response"], [data-testid="model-response"]';
export const MESSAGE_SELECTOR = `${USER_MESSAGE_SELECTOR}, ${MODEL_MESSAGE_SELECTOR}`;

export function isVisible(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isInsideMessage(element: Element): boolean {
  return element.closest(MESSAGE_SELECTOR) !== null;
}

/**
 * First matching element, preferring one that is laid out. jsdom has no layout,
 * so a present-but-zero-rect element is still returned as a fallback.
 */
function firstVisible(
  selectors: readonly string[],
  root: ParentNode = document,
  accept: (element: HTMLElement) => boolean = () => true,
): HTMLElement | null {
  let first: HTMLElement | null = null;
  for (const selector of selectors) {
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      if (!accept(element)) continue;
      if (!first) first = element;
      if (isVisible(element)) return element;
    }
  }
  return first;
}

const COMPOSER_CONTAINER_STOP_TAGS = new Set([
  'BODY',
  'HTML',
  'MAIN',
  'DECLARED-ROUTE-ISLAND-PAGE',
]);

function getComposerContainer(composer: HTMLElement | null): HTMLElement | null {
  if (!composer) return null;
  const explicit = composer.closest<HTMLElement>(COMPOSER_REGION_SELECTOR);
  if (explicit && !isInsideMessage(explicit)) return explicit;

  let current = composer.parentElement;
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (
      COMPOSER_CONTAINER_STOP_TAGS.has(current.tagName) ||
      current.querySelector(MESSAGE_SELECTOR) !== null
    ) {
      break;
    }
    if (current.querySelector('button') !== null) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export function getComposer(): HTMLElement | null {
  return firstVisible(COMPOSER_SELECTORS, document, (element) => !isInsideMessage(element));
}

export function getSendButton(): HTMLElement | null {
  const primary = firstVisible(PRIMARY_SEND_SELECTORS);
  if (primary) return primary;
  const container = getComposerContainer(getComposer());
  if (container) {
    const scoped = firstVisible(
      SCOPED_SEND_SELECTORS,
      container,
      (element) => !element.matches(STOP_BUTTON_HINT_SELECTOR),
    );
    if (scoped) return scoped;
  }
  return firstVisible(FALLBACK_SEND_SELECTORS);
}

export function getStopButton(): HTMLElement | null {
  const primary = firstVisible(PRIMARY_STOP_SELECTORS);
  if (primary) return primary;
  const container = getComposerContainer(getComposer());
  if (container) {
    const scoped = firstVisible(SCOPED_STOP_SELECTORS, container);
    if (scoped) return scoped;
  }
  return firstVisible(FALLBACK_STOP_SELECTORS);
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

export interface ConversationRoute {
  id: string;
  routeKind: ConversationRouteKind;
  gemId?: string;
}

/**
 * Gemini conversation URLs are `/app/<id>`, `/u/<n>/app/<id>`, `/b/<n>/app/<id>`,
 * `/gem/<gemId>/<id>`, or `/share/<id>`. `/app` and `/app/` are new chats.
 */
export function parseConversationRoute(url: string = location.href): ConversationRoute | null {
  try {
    const base = typeof location === 'undefined' ? 'https://gemini.google.com/' : location.href;
    const parsed = new URL(url, base);
    const match = parsed.pathname.match(
      /^(?:\/[ub]\/\d+)?\/(?:app\/([^/]+)|gem\/([^/]+)\/([^/]+)|share\/([^/]+))\/?$/,
    );
    if (!match) return null;
    if (match[1]) {
      const id = decodeId(match[1]);
      return id ? { id, routeKind: 'app' } : null;
    }
    if (match[2] && match[3]) {
      const gemId = decodeId(match[2]);
      const id = decodeId(match[3]);
      return id && gemId ? { id, routeKind: 'gem', gemId } : null;
    }
    if (match[4]) {
      const id = decodeId(match[4]);
      return id ? { id, routeKind: 'share' } : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function getConversationId(url: string = location.href): string | null {
  return parseConversationRoute(url)?.id ?? null;
}

export function getMessageNodes(root: ParentNode = document): HTMLElement[] {
  const matched = Array.from(root.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR));
  if (matched.length <= 1) return matched;
  const set = new Set<Element>(matched);
  return matched.filter((node) => {
    let parent = node.parentElement;
    while (parent) {
      if (set.has(parent)) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

export function getMessageRole(element: Element): string | null {
  if (element.matches(USER_MESSAGE_SELECTOR)) return 'user';
  if (element.matches(MODEL_MESSAGE_SELECTOR)) return 'assistant';
  if (element.closest(USER_MESSAGE_SELECTOR)) return 'user';
  if (element.closest(MODEL_MESSAGE_SELECTOR)) return 'assistant';
  return null;
}

const THINKING_STEPS_SELECTOR =
  '[data-test-id="spark-thinking-steps"], [data-testid="spark-thinking-steps"]';

const USER_PROMPT_CONTENT_SELECTOR =
  '[data-test-id="user-prompt-content"], [data-testid="user-prompt-content"]';

function isInsideThinkingSteps(element: Element): boolean {
  return element.closest(THINKING_STEPS_SELECTOR) !== null;
}

function queryNonThinkingMarkdown(root: Element, selector = '.markdown'): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    if (!isInsideThinkingSteps(element)) return element;
  }
  return null;
}

/** The rendered assistant Markdown for a `model-response` (or its descendants). */
export function getAssistantContent(node: Element): HTMLElement | null {
  if (node.matches('message-content')) {
    return queryNonThinkingMarkdown(node) ?? (node as HTMLElement);
  }
  const scoped = queryNonThinkingMarkdown(node, 'message-content .markdown');
  if (scoped) return scoped;
  if (node.matches('.markdown') && !isInsideThinkingSteps(node)) return node as HTMLElement;
  const fallback =
    queryNonThinkingMarkdown(node) ?? node.querySelector<HTMLElement>('message-content');
  if (fallback) return fallback;
  if (node.matches('[data-test-id="model-response"], [data-testid="model-response"]')) {
    return extractBlockText(node).length > 0 ? (node as HTMLElement) : null;
  }
  return null;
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

export const SKIP_TEXT_SELECTOR = [
  '.cdk-visually-hidden',
  '.screen-reader-user-query-label',
  '.screen-reader-model-response-label',
  'button',
  THINKING_STEPS_SELECTOR,
  '[data-test-id="chat-response-action-bar"]',
  '[data-testid="chat-response-action-bar"]',
  '[data-test-id="user-turn-actions"]',
  '[data-testid="user-turn-actions"]',
  '[data-test-id="user-prompt-collapse-pill"]',
  '[data-testid="user-prompt-collapse-pill"]',
].join(', ');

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
    if (el.matches(SKIP_TEXT_SELECTOR)) {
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
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * User text lives in `.query-text-line` paragraphs (legacy Angular) or
 * `[data-test-id="user-prompt-content"]` / `[data-testid="user-prompt-content"]`
 * (Island UI). Screen-reader labels and turn action controls are always stripped.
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

    const islandPrompt = node.querySelector<HTMLElement>(USER_PROMPT_CONTENT_SELECTOR);
    if (islandPrompt) return extractBlockText(islandPrompt);

    const queryText = node.querySelector<HTMLElement>('.query-text') ?? node;
    return extractBlockText(queryText);
  }

  return (node.textContent ?? '').trim();
}

function containerOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>('.conversation-container');
}

function roleSelector(role: string | null): string | null {
  if (role === 'user') return USER_MESSAGE_SELECTOR;
  if (role === 'assistant') return MODEL_MESSAGE_SELECTOR;
  return null;
}

const MESSAGE_ID_ATTRIBUTES = ['data-message-id', 'data-turn-id', 'data-ve-uid'] as const;

function attributeMessageId(element: Element, role: string): string | null {
  const scope = element.closest<HTMLElement>(MESSAGE_SELECTOR) ?? element;
  const candidates = [
    scope,
    ...scope.querySelectorAll<HTMLElement>('[data-message-id], [data-turn-id], [data-ve-uid]'),
  ];
  for (const node of candidates) {
    for (const attribute of MESSAGE_ID_ATTRIBUTES) {
      const value = node.getAttribute(attribute)?.trim();
      if (value) return `${value}:${role}`;
    }
  }
  return null;
}

function messageByAttribute(messageId: string): HTMLElement | null {
  const scopedMatch = messageId.match(/^(.+):(user|assistant)$/);
  const targetId = scopedMatch?.[1] ?? messageId;
  const targetSelector = roleSelector(scopedMatch?.[2] ?? null);
  const candidates = document.querySelectorAll<HTMLElement>(
    '[data-message-id], [data-turn-id], [data-ve-uid]',
  );
  for (const node of candidates) {
    if (
      !MESSAGE_ID_ATTRIBUTES.some((attribute) => node.getAttribute(attribute)?.trim() === targetId)
    ) {
      continue;
    }
    if (targetSelector) {
      if (node.matches(targetSelector)) return node;
      const host = node.closest<HTMLElement>(targetSelector);
      if (host) return host;
      const inner = node.querySelector<HTMLElement>(targetSelector);
      if (inner) return inner;
      continue;
    }
    if (node.matches(MESSAGE_SELECTOR)) return node;
    const host = node.closest<HTMLElement>(MESSAGE_SELECTOR);
    if (host) return host;
    const inner = node.querySelector<HTMLElement>(MESSAGE_SELECTOR);
    if (inner) return inner;
    return node;
  }
  return null;
}

function messageByPosition(index: number, role: 'user' | 'assistant'): HTMLElement | null {
  const selector = roleSelector(role);
  const containers = Array.from(document.querySelectorAll<HTMLElement>('.conversation-container'));
  if (containers.length > 0) {
    const container = containers[index];
    if (!container || !selector) return null;
    if (container.matches(selector)) return container;
    return container.querySelector<HTMLElement>(selector);
  }
  const node = getMessageNodes()[index];
  if (node && getMessageRole(node) === role) return node;
  return null;
}

/**
 * `<containerId>:user` or `<containerId>:assistant`. Assistant messages fall
 * back to the `message-content` element id when the turn container has no id;
 * DOM message attributes and deterministic positional `turn-<index>:<role>`
 * ids cover Island UI turns without container ids.
 */
export function getMessageId(element: Element): string | null {
  const role = getMessageRole(element);
  if (!role) return null;

  const container = containerOf(element);
  const containerId = container?.id?.trim();
  if (containerId) return `${containerId}:${role}`;

  const attributeId = attributeMessageId(element, role);
  if (attributeId) return attributeId;

  if (role === 'assistant') {
    const content =
      element.tagName === 'MESSAGE-CONTENT'
        ? (element as HTMLElement)
        : (element.querySelector<HTMLElement>('message-content[id]') ??
          element.closest<HTMLElement>('message-content[id]'));
    const id = content?.id?.trim();
    if (id) return id;
  }

  const index = getTurnIndex(element);
  return index !== null ? `turn-${index}:${role}` : null;
}

/** Resolve a message id produced by `getMessageId` back to its DOM node. */
export function getMessageElement(messageId: string): HTMLElement | null {
  const match = messageId.match(/^(.+):(user|assistant)$/);
  if (match?.[1] && match[2]) {
    const container = document.getElementById(match[1]);
    const selector = roleSelector(match[2]);
    if (container && selector) {
      if (container.matches(selector)) return container;
      const node = container.querySelector<HTMLElement>(selector);
      if (node) return node;
    }
  }

  const byId = document.getElementById(messageId);
  if (byId) return byId;

  const byAttribute = messageByAttribute(messageId);
  if (byAttribute) return byAttribute;

  const positional = messageId.match(/^turn-(\d+):(user|assistant)$/);
  if (positional?.[1] && (positional[2] === 'user' || positional[2] === 'assistant')) {
    return messageByPosition(Number(positional[1]), positional[2]);
  }
  return null;
}

/** Zero-based turn index: position of the enclosing container or message node. */
export function getTurnIndex(element: Element): number | null {
  const container = containerOf(element);
  if (container) {
    const containers = Array.from(
      document.querySelectorAll<HTMLElement>('.conversation-container'),
    );
    const index = containers.indexOf(container);
    return index >= 0 ? index : null;
  }
  const host = element.closest<HTMLElement>(MESSAGE_SELECTOR);
  if (!host) return null;
  const nodes = getMessageNodes();
  const index = nodes.indexOf(host);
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
  historyRows: number;
  historyItems: number;
  messageNodes: number;
  sidebarState: 'missing' | 'collapsed' | 'expanded';
}

function sidebarHistoryRowCount(): number {
  const sidebar = document.querySelector('bard-sidenav');
  if (!sidebar) return 0;
  return sidebar.querySelectorAll(
    '.conversation, [data-test-id="conversation"], [data-testid="conversation"], [data-conversation-id]',
  ).length;
}

function sidebarLayoutState(): 'missing' | 'collapsed' | 'expanded' {
  const sidebar = document.querySelector<HTMLElement>('bard-sidenav');
  if (!sidebar) return 'missing';
  const width = sidebar.getBoundingClientRect().width;
  return sidebar.classList.contains('collapsed') || width < 100 ? 'collapsed' : 'expanded';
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
    historyRows: sidebarHistoryRowCount(),
    historyItems: getParsedHistoryRows(),
    messageNodes: messageNodes.length,
    sidebarState: sidebarLayoutState(),
  };
}

/**
 * Gemini's DOM is read-only for this adapter. Conversation mutations (rename,
 * archive, star, delete) are not available, so the UI must gate those actions.
 */
export function hasNativeConversationActions(): false {
  return false;
}
