import type { ConversationMessage } from '@/types/chatgpt';

export const TURN_TIME_SELECTOR = '[data-ax-turn-time]';

export interface TurnTimeLabel {
  text: string;
  title: string;
  dateTime: string;
}

export type TurnTimeFormatter = (createTime: number) => TurnTimeLabel;

const TURN_SELECTOR = '[data-testid^="conversation-turn-"]';

const TIME_STYLE = `
  :host {
    display: block;
    margin: 4px 6px 0;
    color: color-mix(in srgb, currentColor 55%, transparent);
    font-family: var(--ax-font, ui-sans-serif, system-ui, sans-serif);
    font-size: 11px;
    line-height: 1.4;
    letter-spacing: 0.01em;
    font-variant-numeric: tabular-nums;
  }
  :host([data-ax-role='user']) { text-align: right; }
  :host([data-ax-role='assistant']) { text-align: left; }
  time { cursor: default; }
`;

function escapeAttribute(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\\]]/g, '\\$&');
}

function sameLocalDay(a: number, b: number): boolean {
  const left = new Date(a);
  const right = new Date(b);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Format a message time for the inline label. The full date stays in the tooltip. */
export function formatTurnTime(
  createTime: number,
  now = Date.now(),
  locale = 'en-US',
): TurnTimeLabel {
  const date = new Date(createTime);
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  const text = sameLocalDay(createTime, now)
    ? time
    : `${new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date)}, ${time}`;
  const title = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(date);

  return { text, title, dateTime: date.toISOString() };
}

function indexMessages(root: ParentNode): Map<string, HTMLElement> {
  const byId = new Map<string, HTMLElement>();
  for (const element of root.querySelectorAll<HTMLElement>(
    '[data-message-id], [data-message-uuid]',
  )) {
    const id =
      element.getAttribute('data-message-id') ?? element.getAttribute('data-message-uuid');
    if (id && !byId.has(id)) byId.set(id, element);
  }
  return byId;
}

function createTimeNode(doc: Document): HTMLElement {
  const node = doc.createElement('div');
  node.setAttribute('data-ax-turn-time', '');

  try {
    const shadow = node.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = TIME_STYLE;
    shadow.append(style, doc.createElement('time'));
  } catch {
    // Shadow roots are available in every supported Chrome version; this
    // fallback still keeps the timestamp readable if one is unavailable.
    node.textContent = ' ';
  }

  return node;
}

function paint(node: HTMLElement, role: string, label: TurnTimeLabel): void {
  node.setAttribute('data-ax-role', role);
  node.setAttribute('data-ax-label', label.text);
  node.setAttribute('datetime', label.dateTime);
  node.setAttribute('title', label.title);

  const time = node.shadowRoot?.querySelector('time');
  if (time) {
    time.textContent = label.text;
    time.setAttribute('datetime', label.dateTime);
    time.setAttribute('title', label.title);
  } else {
    node.textContent = label.text;
  }
}

/**
 * Insert or update one timestamp under each rendered turn. Idempotent: a second
 * pass with the same messages only repaints, and timestamps for messages that
 * are no longer present (or no longer have a time) are removed.
 */
export function applyTurnTimestamps(
  root: ParentNode,
  messages: ConversationMessage[],
  formatter: TurnTimeFormatter,
): number {
  const container = (root as Node).ownerDocument ?? (root as Document);
  const wanted = new Set<string>();
  const byId = indexMessages(root);
  const fallbackTurns = root.querySelectorAll<HTMLElement>(TURN_SELECTOR);
  let applied = 0;

  messages.forEach((message, index) => {
    if (message.createTime === null) return;
    // Prefer the stable message id, then the rendered turn order.
    const element =
      (message.id ? byId.get(message.id) : undefined) ?? fallbackTurns[index] ?? null;
    if (!element) return;

    const turn = element.closest<HTMLElement>(TURN_SELECTOR) ?? element.parentElement ?? element;
    const key = message.id || `index:${index}`;
    wanted.add(key);

    let node = turn.querySelector<HTMLElement>(
      `${TURN_TIME_SELECTOR}[data-ax-for="${escapeAttribute(key)}"]`,
    );
    if (!node) {
      node = createTimeNode(container);
      node.setAttribute('data-ax-for', key);
      turn.appendChild(node);
    }
    paint(node, message.role, formatter(message.createTime));
    applied += 1;
  });

  for (const node of root.querySelectorAll<HTMLElement>(`${TURN_TIME_SELECTOR}[data-ax-for]`)) {
    const key = node.getAttribute('data-ax-for');
    if (key === null || !wanted.has(key)) node.remove();
  }

  return applied;
}

export function removeTurnTimestamps(root: ParentNode): void {
  for (const node of root.querySelectorAll(TURN_TIME_SELECTOR)) node.remove();
}
