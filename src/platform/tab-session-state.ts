import { browser } from 'wxt/browser';
import { z } from 'zod';
import { TAB_SESSION_STATE_PREFIX } from '@/data/keys';
import type {
  PendingFolderPayload,
  PendingFolderRecord,
  PendingJumpPayload,
} from '@/types/messages';

export const PENDING_FOLDER_TTL_MS = 10 * 60_000;
export const PENDING_JUMP_TTL_MS = 2 * 60_000;
const MAX_CLOCK_SKEW_MS = 60_000;

export const MAX_KNOWN_IDS = 2_000;
export const MAX_PREVIEW_LENGTH = 2_000;

const IdSchema = z.string().min(1).max(256);

export const PendingFolderPayloadSchema = z.object({
  folderId: IdSchema,
  knownIds: z.array(IdSchema).max(MAX_KNOWN_IDS),
  fromId: IdSchema.nullable(),
  account: IdSchema,
});

const PendingFolderRecordSchema = PendingFolderPayloadSchema.extend({
  at: z.number().finite(),
});

export const PendingJumpPayloadSchema = z.object({
  conversationId: IdSchema,
  messageId: z.string().max(256).nullable().optional(),
  messageIndex: z.number().int().min(0),
  preview: z.string().max(MAX_PREVIEW_LENGTH),
  role: z.string().max(64).nullable().optional(),
  passageAnchor: z.boolean().optional(),
});

const PendingJumpRecordSchema = PendingJumpPayloadSchema.extend({
  at: z.number().finite(),
});

type StoredPendingJumpRecord = z.infer<typeof PendingJumpRecordSchema>;

interface StoredTabSessionState {
  pendingFolder?: PendingFolderRecord;
  pendingJump?: StoredPendingJumpRecord;
}

const tabQueues = new Map<number, Promise<void>>();

function assertTabId(tabId: number): number {
  if (!Number.isInteger(tabId) || tabId < 0) {
    throw new Error('Invalid tab id');
  }
  return tabId;
}

function tabStorageKey(tabId: number): string {
  return `${TAB_SESSION_STATE_PREFIX}${assertTabId(tabId)}`;
}

function isExpired(at: number, now: number, ttlMs: number): boolean {
  const age = now - at;
  return age > ttlMs || age < -MAX_CLOCK_SKEW_MS;
}

function toPendingJumpPayload(record: StoredPendingJumpRecord): PendingJumpPayload {
  const payload: PendingJumpPayload = {
    conversationId: record.conversationId,
    messageIndex: record.messageIndex,
    preview: record.preview,
  };
  if (record.messageId !== undefined) payload.messageId = record.messageId;
  if (record.role !== undefined) payload.role = record.role;
  if (record.passageAnchor !== undefined) payload.passageAnchor = record.passageAnchor;
  return payload;
}

async function withTabLock<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  const id = assertTabId(tabId);
  const previous = tabQueues.get(id) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => next);
  tabQueues.set(id, chained);

  await previous;
  try {
    return await work();
  } finally {
    release();
    if (tabQueues.get(id) === chained) {
      tabQueues.delete(id);
    }
  }
}

async function readRawTabState(tabId: number): Promise<Record<string, unknown> | null> {
  const key = tabStorageKey(tabId);
  const result = await browser.storage.session.get(key);
  const value = result[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    await browser.storage.session.remove(key);
    return null;
  }
  return value as Record<string, unknown>;
}

async function writeTabState(tabId: number, state: StoredTabSessionState): Promise<void> {
  const key = tabStorageKey(tabId);
  if (!state.pendingFolder && !state.pendingJump) {
    await browser.storage.session.remove(key);
    return;
  }
  await browser.storage.session.set({ [key]: state });
}

function parseStoredState(
  raw: Record<string, unknown> | null,
  now: number,
): { state: StoredTabSessionState; dirty: boolean } {
  if (!raw) return { state: {}, dirty: false };
  const state: StoredTabSessionState = {};
  let dirty = false;

  if ('pendingFolder' in raw && raw.pendingFolder !== undefined) {
    const parsed = PendingFolderRecordSchema.safeParse(raw.pendingFolder);
    if (parsed.success && !isExpired(parsed.data.at, now, PENDING_FOLDER_TTL_MS)) {
      state.pendingFolder = parsed.data;
    } else {
      dirty = true;
    }
  }

  if ('pendingJump' in raw && raw.pendingJump !== undefined) {
    const parsed = PendingJumpRecordSchema.safeParse(raw.pendingJump);
    if (parsed.success && !isExpired(parsed.data.at, now, PENDING_JUMP_TTL_MS)) {
      state.pendingJump = parsed.data;
    } else {
      dirty = true;
    }
  }

  return { state, dirty };
}

export async function setPendingFolder(
  tabId: number,
  payload: unknown,
  now = Date.now(),
): Promise<boolean> {
  const parsed = PendingFolderPayloadSchema.parse(payload);
  const dedupedKnownIds = Array.from(new Set(parsed.knownIds));
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state } = parseStoredState(raw, now);
    state.pendingFolder = {
      folderId: parsed.folderId,
      knownIds: dedupedKnownIds,
      fromId: parsed.fromId,
      account: parsed.account,
      at: now,
    };
    await writeTabState(tabId, state);
    return true;
  });
}

export async function peekPendingFolder(
  tabId: number,
  now = Date.now(),
): Promise<PendingFolderRecord | null> {
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    if (dirty) {
      await writeTabState(tabId, state);
    }
    return state.pendingFolder ?? null;
  });
}

export async function takePendingFolder(
  tabId: number,
  conversationId: unknown,
  account: unknown,
  now = Date.now(),
): Promise<string | null> {
  const parsedConversationId = IdSchema.parse(conversationId);
  const parsedAccount = IdSchema.parse(account);
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    const pending = state.pendingFolder;
    if (!pending) {
      if (dirty) await writeTabState(tabId, state);
      return null;
    }

    if (pending.account !== parsedAccount) {
      if (dirty) await writeTabState(tabId, state);
      return null;
    }

    if (
      parsedConversationId === pending.fromId ||
      pending.knownIds.includes(parsedConversationId)
    ) {
      if (dirty) await writeTabState(tabId, state);
      return null;
    }

    delete state.pendingFolder;
    await writeTabState(tabId, state);
    return pending.folderId;
  });
}

export async function clearPendingFolder(tabId: number, now = Date.now()): Promise<boolean> {
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    if (state.pendingFolder || dirty) {
      delete state.pendingFolder;
      await writeTabState(tabId, state);
    }
    return true;
  });
}

export async function setPendingJump(
  tabId: number,
  payload: unknown,
  now = Date.now(),
): Promise<boolean> {
  const parsed = PendingJumpPayloadSchema.parse(payload);
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state } = parseStoredState(raw, now);
    state.pendingJump = {
      ...parsed,
      at: now,
    };
    await writeTabState(tabId, state);
    return true;
  });
}

export async function peekPendingJump(
  tabId: number,
  now = Date.now(),
): Promise<PendingJumpPayload | null> {
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    if (dirty) {
      await writeTabState(tabId, state);
    }
    return state.pendingJump ? toPendingJumpPayload(state.pendingJump) : null;
  });
}

export async function takePendingJump(
  tabId: number,
  conversationId?: unknown,
  now = Date.now(),
): Promise<PendingJumpPayload | null> {
  const parsedConversationId =
    conversationId === undefined ? undefined : IdSchema.parse(conversationId);
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    const pending = state.pendingJump;
    if (!pending) {
      if (dirty) await writeTabState(tabId, state);
      return null;
    }

    if (parsedConversationId !== undefined && pending.conversationId !== parsedConversationId) {
      if (dirty) await writeTabState(tabId, state);
      return null;
    }

    delete state.pendingJump;
    await writeTabState(tabId, state);
    return toPendingJumpPayload(pending);
  });
}

export async function clearPendingJump(tabId: number, now = Date.now()): Promise<boolean> {
  return withTabLock(tabId, async () => {
    const raw = await readRawTabState(tabId);
    const { state, dirty } = parseStoredState(raw, now);
    if (state.pendingJump || dirty) {
      delete state.pendingJump;
      await writeTabState(tabId, state);
    }
    return true;
  });
}

export async function clearTabSessionState(tabId: number): Promise<void> {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  await withTabLock(tabId, async () => {
    await browser.storage.session.remove(tabStorageKey(tabId));
  });
}

export type { PendingFolderPayload, PendingFolderRecord, PendingJumpPayload };
