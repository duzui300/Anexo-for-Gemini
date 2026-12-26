import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handler: null as
    | ((
        message: unknown,
        sender: { id?: string; url?: string; frameId?: number },
      ) => Promise<unknown>)
    | null,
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
      getURL: (path: string = '') => `chrome-extension://ext-id/${path.replace(/^\/+/, '')}`,
      onInstalled: { addListener: vi.fn() },
      onConnect: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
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

const contentSender = { id: 'ext-id', url: 'https://gemini.google.com/app/abc', frameId: 0 };
const extensionSender = { id: 'ext-id', url: 'chrome-extension://ext-id/options.html' };

beforeAll(() => {
  backgroundEntry.main();
});

beforeEach(() => {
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
