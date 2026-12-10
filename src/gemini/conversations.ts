import type { MessageRole } from '@/data/schema';
import type {
  BackendStatus,
  ConversationDetail,
  ConversationMessage,
  ConversationSummary,
} from '@/types/conversation';
import {
  getConversationId,
  getMessageId,
  getMessageNodes,
  getMessageRole,
  getMessageText,
} from './selectors';

/**
 * Kept for UI error mapping compatibility. The DOM adapter does not currently
 * call a site API, so this error is not thrown by the functions below.
 */
export class GeminiApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GeminiApiError';
    this.status = status;
  }
}

export interface ConversationPage {
  items: ConversationSummary[];
  total: number | null;
  offset: number;
  limit: number;
  cursor: string | null;
}

export interface ConversationListOptions {
  limit?: number;
  offset?: number;
  archived?: boolean;
}

const HISTORY_ANCHOR_SELECTOR = 'a[href*="/app/"], a[href*="/gem/"]';

function summaryFor(id: string, title: string): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

function titleFromElement(element: Element | null): string {
  return (element?.textContent ?? '').trim();
}

function queryScope(): ParentNode {
  return document.querySelector<HTMLElement>('bard-sidenav') ?? document;
}

/** Unique `/app/<id>` anchors in DOM order. `/app` and `/app/` are new chats. */
function scrapeSidebarItems(): ConversationSummary[] {
  const items: ConversationSummary[] = [];
  const seen = new Set<string>();
  for (const anchor of queryScope().querySelectorAll<HTMLAnchorElement>(HISTORY_ANCHOR_SELECTOR)) {
    let id: string | null;
    try {
      id = getConversationId(new URL(anchor.getAttribute('href') ?? '', location.href).href);
    } catch {
      id = null;
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push(summaryFor(id, titleFromElement(anchor)));
  }
  return items;
}

function firstUserQueryText(maxChars: number): string | null {
  const node = document.querySelector<HTMLElement>('user-query');
  if (!node) return null;
  const text = getMessageText(node).replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text.slice(0, maxChars) : null;
}

function currentConversationTitle(id: string, items: ConversationSummary[]): string {
  const listed = items.find((item) => item.id === id);
  if (listed) return listed.title;

  try {
    const anchor = Array.from(
      queryScope().querySelectorAll<HTMLAnchorElement>(HISTORY_ANCHOR_SELECTOR),
    ).find((element) => {
      try {
        return (
          getConversationId(new URL(element.getAttribute('href') ?? '', location.href).href) === id
        );
      } catch {
        return false;
      }
    });
    const anchorTitle = titleFromElement(anchor ?? null);
    if (anchorTitle) return anchorTitle;
  } catch {
    // Fall through to the page content.
  }

  return firstUserQueryText(80) ?? document.title;
}

/**
 * Scraped history plus the conversation currently on screen. Gemini exposes no
 * list API without its internal RPC token, so the adapter can only show what
 * the sidebar and the active transcript render.
 */
function collectConversationSummaries(): ConversationSummary[] {
  const items = scrapeSidebarItems();
  const currentId = getConversationId();
  if (
    currentId &&
    !items.some((item) => item.id === currentId) &&
    document.querySelector('user-query, model-response') !== null
  ) {
    items.unshift(summaryFor(currentId, currentConversationTitle(currentId, items)));
  }
  return items;
}

export async function listConversationPage(
  options: ConversationListOptions = {},
): Promise<ConversationPage> {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 20;
  const all = collectConversationSummaries();
  return {
    items: all.slice(offset, offset + limit),
    total: all.length,
    offset,
    limit,
    cursor: null,
  };
}

export async function listConversations(
  options: ConversationListOptions = {},
): Promise<ConversationSummary[]> {
  return (await listConversationPage(options)).items;
}

export async function searchConversationPage(
  query: string,
  _cursor?: string | null,
): Promise<ConversationPage> {
  const needle = query.trim().toLowerCase();
  const items = collectConversationSummaries().filter((item) =>
    item.title.toLowerCase().includes(needle),
  );
  return {
    items,
    total: items.length,
    offset: 0,
    limit: items.length,
    cursor: null,
  };
}

export async function searchConversations(
  query: string,
  cursor?: string | null,
): Promise<ConversationSummary[]> {
  return (await searchConversationPage(query, cursor)).items;
}

/**
 * Only the conversation currently rendered in the transcript can be read.
 * Off-screen chats would require navigating Gemini, so they return null.
 */
export async function getConversation(id: string): Promise<ConversationDetail | null> {
  if (!id || id !== getConversationId()) return null;

  const messages: ConversationMessage[] = [];
  for (const node of getMessageNodes()) {
    const role = getMessageRole(node);
    if (role !== 'user' && role !== 'assistant') continue;
    const text = getMessageText(node).trim();
    if (!text) continue;
    messages.push({
      id: getMessageId(node) ?? `dom-${messages.length}`,
      role: role as MessageRole,
      text,
      createTime: null,
    });
  }

  return {
    id,
    title: currentConversationTitle(id, collectConversationSummaries()),
    messages,
    createTime: null,
    updateTime: null,
  };
}

/**
 * Gemini's DOM adapter cannot mutate native conversations. Native mutations
 * are gated behind hasNativeConversationActions(); resolve as a no-op so the
 * organizer's local actions still settle.
 */
export async function deleteConversation(id: string): Promise<void> {
  void id;
}

export interface ConversationPatch {
  title?: string;
  isArchived?: boolean;
  isVisible?: boolean;
  isStarred?: boolean;
  gizmoId?: string | null;
}

/**
 * Native conversation mutations are gated; see deleteConversation above.
 */
export async function patchConversation(id: string, patch: ConversationPatch): Promise<void> {
  void id;
  void patch;
}

export async function checkBackend(): Promise<BackendStatus> {
  return { ok: document.querySelector('bard-sidenav') !== null, plan: null };
}
