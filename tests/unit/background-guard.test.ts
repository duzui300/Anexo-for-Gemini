import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handler: null as
    | ((
        message: unknown,
        sender: {
          id?: string;
          url?: string;
          frameId?: number;
          tab?: { id?: number; url?: string };
        },
      ) => Promise<unknown>)
    | null,
  onTabRemoved: null as ((tabId: number) => void) | null,
  sessionStore: new Map<string, unknown>(),
  dispatchCommand: vi.fn(async () => ({ ok: true })),
  restrictSessionSecretAccess: vi.fn(async () => undefined),
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('wxt/utils/define-background', () => ({
  defineBackground: (main: () => void) => ({ main }),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      id: 'ext-id',
      getURL: (path: string = '') => `chrome-extension://ext-id/${path.replace(/^\/+/, '')}`,
      onInstalled: { addListener: vi.fn() },
      onConnect: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => {
          const value = mocks.sessionStore.get(key);
          return value === undefined ? {} : { [key]: structuredClone(value) };
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) {
            mocks.sessionStore.set(key, structuredClone(value));
          }
        }),
        remove: vi.fn(async (key: string) => {
          mocks.sessionStore.delete(key);
        }),
      },
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
      onRemoved: {
        addListener: vi.fn((listener: (tabId: number) => void) => {
          mocks.onTabRemoved = listener;
        }),
      },
    },
    commands: { onCommand: { addListener: vi.fn() } },
  },
}));

vi.mock('@/ai/background', () => ({
  registerAiPort: vi.fn(),
  testAiConnection: vi.fn(),
}));

vi.mock('@/data/db-service', () => ({
  initDb: vi.fn(async () => ({})),
  getDb: vi.fn(),
  dispatchCommand: mocks.dispatchCommand,
}));

vi.mock('@/platform/messaging', () => ({
  registerRequestHandler: (
    handler: (
      message: unknown,
      sender: { id?: string; url?: string; frameId?: number },
    ) => Promise<unknown>,
  ) => {
    mocks.handler = handler;
  },
}));

vi.mock('@/platform/logger', () => ({
  log: mocks.log,
}));

vi.mock('@/platform/secrets', () => ({
  restrictSessionSecretAccess: mocks.restrictSessionSecretAccess,
}));

import backgroundEntry from '../../src/entrypoints/background';

const contentSender = {
  id: 'ext-id',
  url: 'https://gemini.google.com/app/abc',
  frameId: 0,
  tab: { id: 101 },
};
const extensionSender = { id: 'ext-id', url: 'chrome-extension://ext-id/options.html' };

beforeAll(() => {
  backgroundEntry.main();
});

beforeEach(() => {
  mocks.sessionStore.clear();
  mocks.dispatchCommand.mockClear();
  mocks.log.error.mockClear();
});

describe('background startup', () => {
  it('restricts session secret access level on startup and logs failures', async () => {
    mocks.restrictSessionSecretAccess.mockClear();
    mocks.log.error.mockClear();

    backgroundEntry.main();
    expect(mocks.restrictSessionSecretAccess).toHaveBeenCalledTimes(1);

    const failure = new Error('access level failed');
    mocks.restrictSessionSecretAccess.mockRejectedValueOnce(failure);
    backgroundEntry.main();
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to restrict session secret access level',
      failure,
    );
  });
});

describe('background AI settings guard', () => {
  it('rejects AI settings patches nested in batch/apply from content scripts', async () => {
    const command = {
      kind: 'batch/apply',
      commands: [
        {
          kind: 'batch/apply',
          commands: [
            {
              kind: 'settings/patch',
              patch: { ai: { baseUrl: 'https://attacker.example/v1' } },
            },
          ],
        },
      ],
    };

    await expect(mocks.handler!({ type: 'db:command', command }, contentSender)).rejects.toThrow(
      /AI settings/i,
    );
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it('allows non-AI batches from content scripts and AI batches from extension pages', async () => {
    const nonAi = {
      kind: 'batch/apply',
      commands: [{ kind: 'settings/patch', patch: { theme: 'dark' } }],
    };
    await expect(
      mocks.handler!({ type: 'db:command', command: nonAi }, contentSender),
    ).resolves.toBeDefined();

    const ai = {
      kind: 'batch/apply',
      commands: [
        { kind: 'settings/patch', patch: { ai: { baseUrl: 'https://api.openai.com/v1' } } },
      ],
    };
    await expect(
      mocks.handler!({ type: 'db:command', command: ai }, extensionSender),
    ).resolves.toBeDefined();
    expect(mocks.dispatchCommand).toHaveBeenCalledTimes(2);
  });

  it('rejects direct db/reset from content scripts', async () => {
    await expect(
      mocks.handler!({ type: 'db:command', command: { kind: 'db/reset' } }, contentSender),
    ).rejects.toThrow(/reset/i);
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it('rejects db/reset nested in batch/apply from content scripts', async () => {
    const command = {
      kind: 'batch/apply',
      commands: [
        {
          kind: 'batch/apply',
          commands: [{ kind: 'db/reset' }],
        },
      ],
    };

    await expect(mocks.handler!({ type: 'db:command', command }, contentSender)).rejects.toThrow(
      /reset/i,
    );
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it('rejects direct db/replace from content scripts', async () => {
    await expect(
      mocks.handler!(
        { type: 'db:command', command: { kind: 'db/replace', db: {} } },
        contentSender,
      ),
    ).rejects.toThrow(/replace/i);
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it('rejects db/replace nested in batch/apply from content scripts', async () => {
    const command = {
      kind: 'batch/apply',
      commands: [
        {
          kind: 'batch/apply',
          commands: [{ kind: 'db/replace', db: {} }],
        },
      ],
    };

    await expect(mocks.handler!({ type: 'db:command', command }, contentSender)).rejects.toThrow(
      /replace/i,
    );
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it('allows db/reset and db/replace from extension pages', async () => {
    await expect(
      mocks.handler!({ type: 'db:command', command: { kind: 'db/reset' } }, extensionSender),
    ).resolves.toBeDefined();

    await expect(
      mocks.handler!(
        { type: 'db:command', command: { kind: 'db/replace', db: {} } },
        extensionSender,
      ),
    ).resolves.toBeDefined();

    expect(mocks.dispatchCommand).toHaveBeenCalledTimes(2);
  });
});

describe('background tab session state guard', () => {
  it('stores and consumes pending folder and jump scoped by sender.tab.id', async () => {
    const tab2Sender = {
      id: 'ext-id',
      url: 'https://gemini.google.com/app/def',
      frameId: 0,
      tab: { id: 202 },
    };

    await expect(
      mocks.handler!(
        {
          type: 'tabSession:setPendingFolder',
          payload: { folderId: 'folder-1', knownIds: ['abc'], fromId: 'abc', account: 'u/0' },
        },
        contentSender,
      ),
    ).resolves.toBe(true);

    // Tab 202 cannot read or consume tab 101's pending folder.
    await expect(
      mocks.handler!({ type: 'tabSession:peekPendingFolder' }, tab2Sender),
    ).resolves.toBeNull();
    await expect(
      mocks.handler!(
        { type: 'tabSession:takePendingFolder', conversationId: 'new-conv', account: 'u/0' },
        tab2Sender,
      ),
    ).resolves.toBeNull();

    // Another Gemini account on tab 101 cannot consume tab 101's pending folder.
    await expect(
      mocks.handler!(
        { type: 'tabSession:takePendingFolder', conversationId: 'new-conv', account: 'u/1' },
        contentSender,
      ),
    ).resolves.toBeNull();

    // Tab 101 consumes its own pending folder for the matching account.
    await expect(
      mocks.handler!(
        { type: 'tabSession:takePendingFolder', conversationId: 'new-conv', account: 'u/0' },
        contentSender,
      ),
    ).resolves.toBe('folder-1');

    // Pending jump round-trip on tab 101.
    await expect(
      mocks.handler!(
        {
          type: 'tabSession:setPendingJump',
          payload: { conversationId: 'conv-2', messageIndex: 2, preview: 'Snippet' },
        },
        contentSender,
      ),
    ).resolves.toBe(true);
    await expect(
      mocks.handler!({ type: 'tabSession:peekPendingJump' }, contentSender),
    ).resolves.toEqual({
      conversationId: 'conv-2',
      messageIndex: 2,
      preview: 'Snippet',
    });
    await expect(
      mocks.handler!(
        { type: 'tabSession:takePendingJump', conversationId: 'conv-2' },
        contentSender,
      ),
    ).resolves.toEqual({
      conversationId: 'conv-2',
      messageIndex: 2,
      preview: 'Snippet',
    });
  });

  it('rejects tabSession requests from untrusted senders, subframes, extension pages, or missing tab id', async () => {
    const req = { type: 'tabSession:peekPendingJump' };

    await expect(
      mocks.handler!(req, {
        id: 'ext-id',
        url: 'https://gemini.google.com/app/abc',
        frameId: 0,
      }),
    ).rejects.toThrow(/tab id/i);

    await expect(mocks.handler!(req, extensionSender)).rejects.toThrow(/top-frame Gemini/i);

    await expect(
      mocks.handler!(req, {
        id: 'ext-id',
        url: 'https://gemini.google.com/app/abc',
        frameId: 1,
        tab: { id: 101 },
      }),
    ).rejects.toThrow(/top-frame Gemini/i);

    await expect(
      mocks.handler!(req, {
        id: 'other-ext',
        url: 'https://gemini.google.com/app/abc',
        frameId: 0,
        tab: { id: 101 },
      }),
    ).rejects.toThrow(/Untrusted/i);
  });

  it('rejects malformed or out-of-bounds payloads via Zod without mutating state', async () => {
    await expect(
      mocks.handler!(
        {
          type: 'tabSession:setPendingJump',
          payload: {
            conversationId: 'conv-2',
            messageIndex: -1,
            preview: 'bad index',
          },
        },
        contentSender,
      ),
    ).rejects.toThrow();

    await expect(
      mocks.handler!(
        {
          type: 'tabSession:setPendingJump',
          payload: {
            conversationId: 'conv-2',
            messageIndex: 0,
            preview: 'a'.repeat(2_001),
          },
        },
        contentSender,
      ),
    ).rejects.toThrow();

    expect(mocks.sessionStore.size).toBe(0);
  });

  it('cleans up tab session state when browser.tabs.onRemoved fires', async () => {
    await mocks.handler!(
      {
        type: 'tabSession:setPendingJump',
        payload: { conversationId: 'conv-2', messageIndex: 0, preview: 'Hi' },
      },
      contentSender,
    );
    expect(mocks.sessionStore.size).toBe(1);

    mocks.onTabRemoved!(101);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.sessionStore.size).toBe(0);
  });
});
