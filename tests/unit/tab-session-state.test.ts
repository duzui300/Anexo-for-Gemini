import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      session: {
        get: vi.fn(async (key: string) => {
          const value = sessionStore.get(key);
          return value === undefined ? {} : { [key]: structuredClone(value) };
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) {
            sessionStore.set(key, structuredClone(value));
          }
        }),
        remove: vi.fn(async (key: string) => {
          sessionStore.delete(key);
        }),
      },
    },
  },
}));

import { TAB_SESSION_STATE_PREFIX } from '@/data/keys';
import {
  clearPendingFolder,
  clearPendingJump,
  clearTabSessionState,
  MAX_KNOWN_IDS,
  MAX_PREVIEW_LENGTH,
  peekPendingFolder,
  peekPendingJump,
  PENDING_FOLDER_TTL_MS,
  PENDING_JUMP_TTL_MS,
  setPendingFolder,
  setPendingJump,
  takePendingFolder,
  takePendingJump,
} from '@/platform/tab-session-state';

describe('tab-session-state service', () => {
  beforeEach(() => {
    sessionStore.clear();
  });

  describe('pending folder', () => {
    it('isolates pending folder assignments per tab and consumes on first new conversation', async () => {
      const now = 1_000_000;
      await setPendingFolder(
        10,
        {
          folderId: 'folder-a',
          knownIds: ['existing-1', 'existing-1'],
          fromId: 'existing-1',
          account: 'u/0',
        },
        now,
      );

      // Different tab cannot peek or consume tab 10's pending folder.
      expect(await peekPendingFolder(20, now)).toBeNull();
      expect(await takePendingFolder(20, 'new-conv', 'u/0', now)).toBeNull();

      // Same tab preserves pending record for source and known conversations.
      expect(await takePendingFolder(10, 'existing-1', 'u/0', now)).toBeNull();
      expect(await peekPendingFolder(10, now)).toEqual({
        folderId: 'folder-a',
        knownIds: ['existing-1'],
        fromId: 'existing-1',
        account: 'u/0',
        at: now,
      });

      // Consumes for a genuinely new conversation in the matching account and removes the storage entry.
      expect(await takePendingFolder(10, 'new-conv', 'u/0', now)).toBe('folder-a');
      expect(await takePendingFolder(10, 'another-conv', 'u/0', now)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });

    it('does not consume pending folder across accounts and preserves it until returning to the original account', async () => {
      const now = 1_000_000;
      await setPendingFolder(
        10,
        {
          folderId: 'folder-work',
          knownIds: ['conv-a'],
          fromId: 'conv-a',
          account: 'u/0',
        },
        now,
      );

      // Switching to another account and opening an unfiled chat must not consume the record.
      expect(await takePendingFolder(10, 'other-account-conv', 'u/1', now)).toBeNull();
      expect(await takePendingFolder(10, 'brand-account-conv', 'b/0', now)).toBeNull();
      expect(await peekPendingFolder(10, now)).toEqual({
        folderId: 'folder-work',
        knownIds: ['conv-a'],
        fromId: 'conv-a',
        account: 'u/0',
        at: now,
      });

      // Returning to the original account within TTL consumes it for a new conversation.
      expect(await takePendingFolder(10, 'new-u0-conv', 'u/0', now + 5_000)).toBe('folder-work');
      expect(await peekPendingFolder(10, now + 5_000)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });

    it('discards and cleans up legacy pending folder records missing a valid account on read', async () => {
      const now = 1_000_000;
      sessionStore.set(`${TAB_SESSION_STATE_PREFIX}12`, {
        pendingFolder: { folderId: 'folder-legacy', knownIds: [], fromId: null, at: now },
      });

      expect(await takePendingFolder(12, 'new-conv', 'u/0', now)).toBeNull();
      expect(sessionStore.has(`${TAB_SESSION_STATE_PREFIX}12`)).toBe(false);

      sessionStore.set(`${TAB_SESSION_STATE_PREFIX}13`, {
        pendingFolder: {
          folderId: 'folder-empty-acct',
          knownIds: [],
          fromId: null,
          account: '',
          at: now,
        },
      });

      expect(await takePendingFolder(13, 'new-conv', 'u/0', now)).toBeNull();
      expect(sessionStore.has(`${TAB_SESSION_STATE_PREFIX}13`)).toBe(false);
    });

    it('enforces 10-minute TTL and negative clock-skew expiry', async () => {
      const now = 1_000_000;
      await setPendingFolder(
        1,
        { folderId: 'folder-a', knownIds: [], fromId: null, account: 'u/0' },
        now,
      );

      expect(await peekPendingFolder(1, now + PENDING_FOLDER_TTL_MS)).not.toBeNull();
      expect(
        await takePendingFolder(1, 'new-conv', 'u/0', now + PENDING_FOLDER_TTL_MS + 1),
      ).toBeNull();
      expect(sessionStore.size).toBe(0);

      await setPendingFolder(
        1,
        { folderId: 'folder-b', knownIds: [], fromId: null, account: 'u/0' },
        now,
      );
      expect(await peekPendingFolder(1, now - 60_001)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });

    it('validates payloads with Zod and rejects knownIds exceeding 2,000 items or invalid account', async () => {
      const tooMany = Array.from({ length: MAX_KNOWN_IDS + 1 }, (_, i) => `conv-${i}`);
      await expect(
        setPendingFolder(1, {
          folderId: 'folder-a',
          knownIds: tooMany,
          fromId: null,
          account: 'u/0',
        }),
      ).rejects.toThrow();

      await expect(
        setPendingFolder(1, { folderId: '', knownIds: [], fromId: null, account: 'u/0' }),
      ).rejects.toThrow();

      await expect(
        setPendingFolder(1, { folderId: 'folder-a', knownIds: [], fromId: null, account: '' }),
      ).rejects.toThrow();

      await expect(takePendingFolder(1, 'new-conv', '')).rejects.toThrow();

      expect(sessionStore.size).toBe(0);
    });

    it('cleans up malformed stored pending folder records on read', async () => {
      sessionStore.set(`${TAB_SESSION_STATE_PREFIX}5`, {
        pendingFolder: { folderId: 123, knownIds: 'bad', at: 'nope' },
      });

      expect(await peekPendingFolder(5)).toBeNull();
      expect(sessionStore.has(`${TAB_SESSION_STATE_PREFIX}5`)).toBe(false);
    });

    it('clears pending folder without disturbing pending jump on the same tab', async () => {
      const now = 1_000_000;
      await setPendingFolder(
        7,
        { folderId: 'folder-a', knownIds: [], fromId: null, account: 'u/0' },
        now,
      );
      await setPendingJump(7, { conversationId: 'conv-2', messageIndex: 2, preview: 'Hello' }, now);

      await clearPendingFolder(7, now);
      expect(await peekPendingFolder(7, now)).toBeNull();
      expect(await peekPendingJump(7, now)).toEqual({
        conversationId: 'conv-2',
        messageIndex: 2,
        preview: 'Hello',
      });
    });
  });

  describe('pending jump', () => {
    it('stores, peeks, and consumes pending jump scoped to tab and conversation', async () => {
      const now = 2_000_000;
      await setPendingJump(
        11,
        {
          conversationId: 'conv-target',
          messageId: 'm4',
          messageIndex: 3,
          preview: 'Target preview',
          role: 'assistant',
          passageAnchor: true,
        },
        now,
      );

      expect(await peekPendingJump(12, now)).toBeNull();
      expect(await peekPendingJump(11, now)).toEqual({
        conversationId: 'conv-target',
        messageId: 'm4',
        messageIndex: 3,
        preview: 'Target preview',
        role: 'assistant',
        passageAnchor: true,
      });

      // Mismatched conversationId does not consume on take.
      expect(await takePendingJump(11, 'conv-other', now)).toBeNull();
      expect(await peekPendingJump(11, now)).not.toBeNull();

      // Matching conversationId consumes and clears storage.
      expect(await takePendingJump(11, 'conv-target', now)).toEqual({
        conversationId: 'conv-target',
        messageId: 'm4',
        messageIndex: 3,
        preview: 'Target preview',
        role: 'assistant',
        passageAnchor: true,
      });
      expect(await peekPendingJump(11, now)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });

    it('enforces 2-minute TTL on pending jump and clears expired entries on read', async () => {
      const now = 2_000_000;
      await setPendingJump(
        11,
        { conversationId: 'conv-target', messageIndex: 0, preview: 'Hi' },
        now,
      );

      expect(await peekPendingJump(11, now + PENDING_JUMP_TTL_MS)).not.toBeNull();
      expect(await peekPendingJump(11, now + PENDING_JUMP_TTL_MS + 1)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });

    it('validates preview length <= 2,000 and messageIndex as non-negative int', async () => {
      await expect(
        setPendingJump(1, {
          conversationId: 'conv-1',
          messageIndex: -1,
          preview: 'ok',
        }),
      ).rejects.toThrow();

      await expect(
        setPendingJump(1, {
          conversationId: 'conv-1',
          messageIndex: 1.5,
          preview: 'ok',
        }),
      ).rejects.toThrow();

      await expect(
        setPendingJump(1, {
          conversationId: 'conv-1',
          messageIndex: 0,
          preview: 'x'.repeat(MAX_PREVIEW_LENGTH + 1),
        }),
      ).rejects.toThrow();

      expect(sessionStore.size).toBe(0);
    });

    it('clears pending jump explicitly', async () => {
      const now = 2_000_000;
      await setPendingJump(3, { conversationId: 'conv-1', messageIndex: 0, preview: 'Hi' }, now);
      await clearPendingJump(3, now);
      expect(await peekPendingJump(3, now)).toBeNull();
      expect(sessionStore.size).toBe(0);
    });
  });

  describe('tab cleanup and concurrency', () => {
    it('removes all state for a closed tab via clearTabSessionState', async () => {
      const now = 3_000_000;
      await setPendingFolder(
        42,
        { folderId: 'folder-a', knownIds: [], fromId: null, account: 'u/0' },
        now,
      );
      await setPendingJump(42, { conversationId: 'conv-1', messageIndex: 0, preview: 'Hi' }, now);
      await setPendingFolder(
        99,
        { folderId: 'folder-b', knownIds: [], fromId: null, account: 'u/0' },
        now,
      );

      await clearTabSessionState(42);

      expect(await peekPendingFolder(42, now)).toBeNull();
      expect(await peekPendingJump(42, now)).toBeNull();
      expect(await peekPendingFolder(99, now)).not.toBeNull();
    });

    it('serializes concurrent writes on the same tab without clobbering sibling fields', async () => {
      const now = 3_000_000;
      await Promise.all([
        setPendingFolder(
          8,
          { folderId: 'folder-a', knownIds: [], fromId: null, account: 'u/0' },
          now,
        ),
        setPendingJump(8, { conversationId: 'conv-1', messageIndex: 1, preview: 'Hi' }, now),
      ]);

      expect(await peekPendingFolder(8, now)).not.toBeNull();
      expect(await peekPendingJump(8, now)).not.toBeNull();
    });
  });
});
