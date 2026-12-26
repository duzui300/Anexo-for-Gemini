import { resolveTheme } from '@/app/theme';
import {
  getMessageElement,
  getMessageNodes,
  getMessageRole,
  getMessageText,
  MESSAGE_SELECTOR,
  MODEL_MESSAGE_SELECTOR,
  SKIP_TEXT_SELECTOR,
  USER_MESSAGE_SELECTOR,
} from '@/gemini/selectors';

export interface JumpTarget {
  messageId?: string | null;
  index: number;
  total: number;
  preview?: string | null;
  role?: string | null;
  passageAnchor?: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```[^\n]*/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, ' ')
    .replace(/[*_`~]/g, ' ');
}

/** Strip the markdown syntax Gemini removes when it renders a message. */
function searchable(text: string): string {
  return normalize(stripMarkdown(text).replace(/[#>*_`~|]/g, ' '));
}

/** A normalized needle that can still be located in the rendered text. */
function plainNeedle(text: string): string | null {
  const plain = normalize(stripMarkdown(text).replace(/[>|]/g, ' '));
  return plain.length > 0 ? plain.slice(0, 100) : null;
}

function outermost(elements: HTMLElement[]): HTMLElement[] {
  const present = new Set(elements);
  return elements.filter((element) => {
    let parent = element.parentElement;
    while (parent) {
      if (present.has(parent as HTMLElement)) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

const ISLAND_SECTION_SELECTOR = 'declared-route-island-page section';

const ID_ATTRIBUTE_SELECTOR = [
  '.conversation-container[id]',
  '[data-message-id]',
  '[data-turn-id]',
  '[data-ve-uid]',
  'message-content[id]',
].join(', ');

const FLASH_FALLBACK_SELECTORS = [
  '.conversation-container',
  MESSAGE_SELECTOR,
  ISLAND_SECTION_SELECTOR,
] as const;

const POSITIONAL_TURN_ID_RE = /^turn-\d+:(user|assistant)$/;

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

function turnElements(): HTMLElement[] {
  const containers = outermost(
    Array.from(document.querySelectorAll<HTMLElement>('.conversation-container')),
  );
  if (containers.length > 0) return containers;
  const messages = getMessageNodes();
  if (messages.length > 0) return messages;
  return outermost(Array.from(document.querySelectorAll<HTMLElement>(ISLAND_SECTION_SELECTOR)));
}

/**
 * Gemini wraps each prompt and response in a `.conversation-container` whose id
 * is shared by both. Anexo stores `<containerId>:user` / `<containerId>:assistant`;
 * assistant ids may fall back to the `message-content` element id.
 */
function findById(messageId: string): HTMLElement | null {
  return getMessageElement(messageId);
}

function idAttributesInDom(): boolean {
  return document.querySelector(ID_ATTRIBUTE_SELECTOR) !== null;
}

interface TextCandidate {
  element: HTMLElement;
  text: string;
  user: boolean;
}

export interface JumpHit {
  element: HTMLElement;
  text?: string;
}

function textCandidates(): TextCandidate[] {
  let elements = getMessageNodes();
  if (elements.length === 0) elements = turnElements();

  const unique = outermost(elements);
  unique.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

  return unique.map((element) => ({
    element,
    text: searchable(getMessageText(element)),
    user:
      getMessageRole(element) === 'user' || Boolean(element.querySelector(USER_MESSAGE_SELECTOR)),
  }));
}

interface TextNeedle {
  value: string;
  exact: boolean;
}

function needlesFor(preview: string, passageAnchor = false): TextNeedle[] {
  const clean = searchable(preview);
  if (!clean) return [];
  if (clean.length <= 24) return [{ value: clean, exact: !passageAnchor }];
  if (clean.length <= 240) return [{ value: clean, exact: false }];

  const middle = Math.floor(clean.length / 2) - 100;
  const values = [clean.slice(0, 200), clean.slice(middle, middle + 200), clean.slice(-200)];
  return values
    .filter((value, index) => value.length >= 24 && values.indexOf(value) === index)
    .map((value) => ({ value, exact: false }));
}

function pickMatch(matches: TextCandidate[], target: JumpTarget): TextCandidate | null {
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0]!;
  const ratio = target.total > 1 ? Math.min(1, Math.max(0, target.index / (target.total - 1))) : 0;
  const position = Math.min(
    matches.length - 1,
    Math.max(0, Math.round(ratio * (matches.length - 1))),
  );
  return matches[position] ?? matches[0]!;
}

function findByText(target: JumpTarget, uniqueOnly = false): JumpHit | null {
  const preview = target.preview ?? '';
  const passageAnchor = Boolean(target.passageAnchor);
  const needles = needlesFor(preview, passageAnchor);
  if (needles.length === 0) return null;

  let candidates = textCandidates();
  if (target.role === 'user' && candidates.some((candidate) => candidate.user)) {
    candidates = candidates.filter((candidate) => candidate.user);
  } else if (target.role === 'assistant' && candidates.some((candidate) => !candidate.user)) {
    candidates = candidates.filter((candidate) => !candidate.user);
  }

  const plain = plainNeedle(preview);
  const normalizedPreview = normalize(preview) || undefined;
  for (const needle of needles) {
    const exact = candidates.filter((candidate) => candidate.text === needle.value);
    const usedSubstringFallback = exact.length === 0 && needle.exact && !uniqueOnly;
    const matches =
      exact.length > 0
        ? exact
        : needle.exact && uniqueOnly
          ? []
          : candidates.filter((candidate) => candidate.text.includes(needle.value));
    if (uniqueOnly) {
      // A missing id can mean the rendered turn was replaced. Match its text
      // only when exactly one node contains it.
      if (matches.length === 1) {
        return {
          element: matches[0]!.element,
          text: passageAnchor ? normalizedPreview : needle.exact ? undefined : (plain ?? undefined),
        };
      }
      continue;
    }
    const picked = pickMatch(matches, target);
    if (picked) {
      return {
        element: picked.element,
        text:
          passageAnchor || usedSubstringFallback
            ? normalizedPreview
            : matches.length === 1 && !needle.exact
              ? (plain ?? undefined)
              : undefined,
      };
    }
  }

  return null;
}

function isPositionalTurnId(id: string): boolean {
  return POSITIONAL_TURN_ID_RE.test(id);
}

function isSyntheticDomId(id: string): boolean {
  return /^dom-\d+$/.test(id) || isPositionalTurnId(id);
}

function findByDirectDomId(messageId: string): HTMLElement | null {
  const match = messageId.match(/^(.+):(user|assistant)$/);
  if (match?.[1] && match[2]) {
    const container = document.getElementById(match[1]);
    const selector = match[2] === 'user' ? USER_MESSAGE_SELECTOR : MODEL_MESSAGE_SELECTOR;
    if (container) {
      if (container.matches(selector)) return container;
      const node = container.querySelector<HTMLElement>(selector);
      if (node) return node;
    }
    return null;
  }
  return document.getElementById(messageId);
}

export function findTarget(target: JumpTarget): JumpHit | null {
  if (target.messageId) {
    if (!isSyntheticDomId(target.messageId)) {
      const byId = findById(target.messageId);
      if (byId) {
        const text = target.preview ? normalize(target.preview) || undefined : undefined;
        return { element: byId, text };
      }
      // The id may have been dropped while the response stayed rendered; a
      // unique text match still lands on the right message.
      if (idAttributesInDom()) return findByText(target, true);
    } else if (isPositionalTurnId(target.messageId)) {
      // A classic `.conversation-container` can carry a literal id like
      // `turn-1`; honor exact DOM ids before falling back to preview matching.
      const byDirectId = findByDirectDomId(target.messageId);
      if (byDirectId) {
        const text = target.preview ? normalize(target.preview) || undefined : undefined;
        return text ? { element: byDirectId, text } : { element: byDirectId };
      }
      // For Island UI positional turn IDs with a non-empty preview, verify
      // whether the positional turn still contains the preview before falling back.
      const preview = target.preview?.trim() ?? '';
      if (preview) {
        const byPositionalId = findById(target.messageId);
        if (byPositionalId) {
          const cleanPreview = searchable(preview);
          const matches =
            Boolean(findRange(byPositionalId, preview)) ||
            (cleanPreview.length > 0 &&
              searchable(getMessageText(byPositionalId)).includes(cleanPreview));
          if (matches) {
            return { element: byPositionalId, text: normalize(preview) || undefined };
          }
        }
      }
    }
  }
  const byText = findByText(target);
  if (byText) return byText;
  if (target.messageId && isPositionalTurnId(target.messageId) && !(target.preview ?? '').trim()) {
    const byId = findById(target.messageId);
    if (byId) return { element: byId };
  }
  return null;
}

export function findRange(root: HTMLElement, rawNeedle: string): Range | null {
  const exactNeedle = normalize(rawNeedle);
  if (!exactNeedle || root.matches(SKIP_TEXT_SELECTOR)) return null;

  let haystack = '';
  const map: ({ node: Text; offset: number } | null)[] = [];
  let pendingSpace = false;

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      const value = text.nodeValue ?? '';
      for (let offset = 0; offset < value.length; offset += 1) {
        const char = value[offset]!;
        if (/\s/.test(char)) {
          if (haystack.length > 0) pendingSpace = true;
        } else {
          if (pendingSpace) {
            haystack += ' ';
            map.push(null);
            pendingSpace = false;
          }
          haystack += char.toLowerCase();
          map.push({ node: text, offset });
        }
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.matches(SKIP_TEXT_SELECTOR)) return;
    if (el.tagName === 'BR') {
      if (haystack.length > 0) pendingSpace = true;
      return;
    }
    const isBlock = BLOCK_TAGS.has(el.tagName);
    if (isBlock && haystack.length > 0) pendingSpace = true;
    for (const child of el.childNodes) walk(child);
    if (isBlock && haystack.length > 0) pendingSpace = true;
  };
  walk(root);

  const candidates: string[] = [exactNeedle];
  const stripped = normalize(stripMarkdown(rawNeedle).replace(/[>|]/g, ' '));
  if (stripped && stripped !== exactNeedle) candidates.push(stripped);
  if (stripped.length > 100) {
    const prefix = stripped.slice(0, 100);
    if (!candidates.includes(prefix)) candidates.push(prefix);
  }

  for (const needle of candidates) {
    const start = haystack.indexOf(needle);
    if (start < 0) continue;
    const first = map[start];
    const last = map[start + needle.length - 1];
    if (!first || !last) continue;
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, Math.min(last.offset + 1, (last.node.nodeValue ?? '').length));
    return range;
  }

  return null;
}

interface FlashState {
  timer: number;
  outline: string;
  outlineOffset: string;
  transition: string;
}

const activeFlashes = new WeakMap<HTMLElement, FlashState>();

function flashElement(element: HTMLElement): void {
  let target = element;
  if (target.getBoundingClientRect().height === 0) {
    for (const selector of FLASH_FALLBACK_SELECTORS) {
      const fallback = target.closest<HTMLElement>(selector);
      if (fallback && fallback.getBoundingClientRect().height > 0) {
        target = fallback;
        break;
      }
    }
  }
  const existing = activeFlashes.get(target);
  const previous = existing
    ? {
        outline: existing.outline,
        outlineOffset: existing.outlineOffset,
        transition: existing.transition,
      }
    : {
        outline: target.style.outline,
        outlineOffset: target.style.outlineOffset,
        transition: target.style.transition,
      };
  if (existing) window.clearTimeout(existing.timer);

  const outlineColor = resolveTheme('system') === 'dark' ? '#a8c7fa' : '#0b57d0';
  target.style.transition = 'outline-color 480ms ease-in-out';
  target.style.outline = `2px solid ${outlineColor}`;
  target.style.outlineOffset = '4px';
  const timer = window.setTimeout(() => {
    target.style.outline = previous.outline;
    target.style.outlineOffset = previous.outlineOffset;
    target.style.transition = previous.transition;
    activeFlashes.delete(target);
  }, 1_600);
  activeFlashes.set(target, { timer, ...previous });
}

function flash(hit: JumpHit): void {
  const { element, text } = hit;
  const range = text ? findRange(element, text) : null;
  const rangeRect = range?.getBoundingClientRect();
  if (range && rangeRect && rangeRect.height > 0) {
    const scroller = threadScroller();
    const start = range.startContainer.parentElement;
    const block =
      start?.closest<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, table') ??
      start ??
      element;
    if (scroller) {
      const isRootScroller = scroller === document.scrollingElement;
      const scrollerTop = isRootScroller ? 0 : scroller.getBoundingClientRect().top;
      const viewportHeight = isRootScroller
        ? scroller.clientHeight || window.innerHeight
        : scroller.clientHeight;
      const top = scroller.scrollTop + (rangeRect.top - scrollerTop) - viewportHeight * 0.28;
      scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    } else {
      block.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    flashElement(block);
    return;
  }

  element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  flashElement(element);
}

function threadScroller(): HTMLElement | null {
  // The sidebar also renders an infinite scroller; never let it win over the
  // transcript. Prefer the chat window, then any scroller outside the sidenav.
  const direct =
    document.querySelector<HTMLElement>('chat-window infinite-scroller.chat-history') ??
    Array.from(document.querySelectorAll<HTMLElement>('infinite-scroller.chat-history')).find(
      (element) => !element.closest('bard-sidenav'),
    ) ??
    null;
  if (direct) return direct;

  let current: HTMLElement | null =
    document.querySelector<HTMLElement>('.conversation-container') ??
    document.querySelector<HTMLElement>('chat-window') ??
    document.querySelector<HTMLElement>('declared-route-island-page article') ??
    getMessageNodes()[0] ??
    document.querySelector<HTMLElement>(ISLAND_SECTION_SELECTOR) ??
    null;
  while (current) {
    if (!current.closest('bard-sidenav')) {
      const style = getComputedStyle(current);
      if (
        (style.overflowY === 'auto' ||
          style.overflowY === 'scroll' ||
          style.overflowY === 'overlay') &&
        current.clientHeight > 240 &&
        current.scrollHeight > current.clientHeight
      ) {
        return current;
      }
    }
    current = current.parentElement;
  }
  const root = document.scrollingElement;
  if (
    root instanceof HTMLElement &&
    root.scrollHeight > root.clientHeight &&
    root.scrollHeight > 240
  ) {
    return root;
  }
  return null;
}

function domSignal(): string {
  return [
    document.querySelectorAll('.conversation-container').length,
    document.querySelectorAll(USER_MESSAGE_SELECTOR).length,
    document.querySelectorAll(MODEL_MESSAGE_SELECTOR).length,
    document.querySelectorAll(ISLAND_SECTION_SELECTOR).length,
  ].join(':');
}

async function waitForGrowth(
  scroller: HTMLElement,
  height: number,
  signal: string,
  timeout: number,
): Promise<boolean> {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    await sleep(150);
    if (scroller.scrollHeight !== height || domSignal() !== signal) return true;
  }
  return false;
}

let activeJumpSeq = 0;

async function findAfterLoading(
  target: JumpTarget,
  scroller: HTMLElement,
  seq: number,
): Promise<JumpHit | null> {
  const stale = () => seq !== activeJumpSeq;
  const maxTop = (): number => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const ratio = target.total > 1 ? Math.min(1, Math.max(0, target.index / (target.total - 1))) : 0;
  const initialTop = scroller.scrollTop;

  const attemptScroll = async (top: number): Promise<JumpHit | null> => {
    if (stale()) return null;
    scroller.scrollTop = Math.min(maxTop(), Math.max(0, top));
    await sleep(350);
    if (stale()) return null;
    return findTarget(target);
  };

  const proportional = await attemptScroll(ratio * maxTop());
  if (proportional || stale()) return proportional;

  let edge: 'top' | 'bottom' = ratio < 0.5 ? 'top' : 'bottom';
  let switched = false;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (stale()) return null;
    const height = scroller.scrollHeight;
    const signal = domSignal();
    scroller.scrollTop = edge === 'top' ? 0 : maxTop();
    const grew = await waitForGrowth(scroller, height, signal, 1_400);
    if (stale()) return null;
    const found = findTarget(target);
    if (found) return found;

    if (!grew) {
      if (switched) break;
      edge = edge === 'top' ? 'bottom' : 'top';
      switched = true;
    }
  }

  for (const offset of [0, 0.1, -0.1, 0.22, -0.22]) {
    if (stale()) return null;
    const topRatio = Math.min(1, Math.max(0, ratio + offset));
    const found = await attemptScroll(topRatio * maxTop());
    if (found || stale()) return found;
  }

  if (!stale()) scroller.scrollTop = Math.min(initialTop, maxTop());
  return null;
}

/**
 * Jump to a stored message in Gemini's virtualized transcript. Message ids are
 * the only reliable mapping: a turn groups a prompt and its answer, so a local
 * message index does not equal a DOM turn index. When fewer turns are mounted
 * than the conversation contains, progressively load older history before
 * matching.
 */
export async function jumpToMessage(target: JumpTarget): Promise<boolean> {
  const seq = ++activeJumpSeq;
  const direct = findTarget(target);
  if (direct) {
    flash(direct);
    return true;
  }

  const scroller = threadScroller();
  if (!scroller) return false;

  const loaded = await findAfterLoading(target, scroller, seq);
  if (!loaded || seq !== activeJumpSeq) return false;
  flash(loaded);
  return true;
}
