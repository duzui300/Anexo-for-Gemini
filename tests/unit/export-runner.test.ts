import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportJob } from '@/types/messages';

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
  sessionStore: new Map<string, unknown>(),
  tabsCreate: vi.fn(async (_props: { url?: string; active?: boolean }) => ({ id: 900 })),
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
      onMessage: { addListener: vi.fn() },
      sendMessage: vi.fn(),
    },
    storage: {
      session: {
        get: vi.fn(async (key: string | null) => {
          if (key === null) {
            const all: Record<string, unknown> = {};
            for (const [k, v] of mocks.sessionStore.entries()) {
              all[k] = structuredClone(v);
            }
            return all;
          }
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
      create: mocks.tabsCreate,
      onRemoved: { addListener: vi.fn() },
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
  dispatchCommand: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/platform/messaging', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    registerRequestHandler: (
      handler: (
        message: unknown,
        sender: { id?: string; url?: string; frameId?: number },
      ) => Promise<unknown>,
    ) => {
      mocks.handler = handler;
    },
  };
});

vi.mock('@/platform/logger', () => ({
  log: mocks.log,
}));

vi.mock('@/platform/secrets', () => ({
  restrictSessionSecretAccess: mocks.restrictSessionSecretAccess,
}));

import backgroundEntry from '@/entrypoints/background';
import {
  EXPORT_JOB_PREFIX,
  EXPORT_JOB_TTL_MS,
  claimExportJob,
  createDownloadExportJob,
  resetExportJobTimersForTests,
} from '@/entrypoints/export-runner/jobs';
import {
  extractTokenFromHash,
  renderPrintDocument,
  runExportRunner,
} from '@/entrypoints/export-runner/runner';
import { isRuntimeRequest } from '@/platform/messaging';

const geminiSender = {
  id: 'ext-id',
  url: 'https://gemini.google.com/app/conv-1',
  frameId: 0,
  tab: { id: 42 },
};

const runnerSender = {
  id: 'ext-id',
  url: 'chrome-extension://ext-id/export-runner.html',
  frameId: 0,
  tab: { id: 900 },
};

beforeAll(() => {
  backgroundEntry.main();
});

beforeEach(() => {
  resetExportJobTimersForTests();
  mocks.sessionStore.clear();
  mocks.tabsCreate.mockReset();
  mocks.tabsCreate.mockResolvedValue({ id: 900 });
  mocks.restrictSessionSecretAccess.mockClear();
  mocks.log.error.mockClear();
});

afterEach(() => {
  resetExportJobTimersForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.head.querySelectorAll('style[data-anexo-export-style]').forEach((node) => node.remove());
  window.history.replaceState(null, '', '/');
});

describe('export runtime messaging allowlist', () => {
  it('accepts export:download, export:print, and export:claim', () => {
    expect(isRuntimeRequest({ type: 'export:download' })).toBe(true);
    expect(isRuntimeRequest({ type: 'export:print' })).toBe(true);
    expect(isRuntimeRequest({ type: 'export:claim' })).toBe(true);
    expect(isRuntimeRequest({ type: 'export:unknown' })).toBe(false);
  });
});

describe('background export handoff and access control', () => {
  it('stores download jobs in session storage, opens an inactive runner tab with token fragment, and enforces single-use claim', async () => {
    const secretPayload = JSON.stringify({ app: 'anexo', secret: 'private-note-xyz' });

    await expect(
      mocks.handler!(
        {
          type: 'export:download',
          payload: {
            filename: 'anexo-backup-2026-12-25.json',
            content: secretPayload,
            mime: 'application/json',
          },
        },
        geminiSender,
      ),
    ).resolves.toBe(true);

    expect(mocks.restrictSessionSecretAccess).toHaveBeenCalled();
    expect(mocks.tabsCreate).toHaveBeenCalledTimes(1);
    const created = mocks.tabsCreate.mock.calls[0]![0];
    expect(created.active).toBe(false);
    expect(created.url).toMatch(
      /^chrome-extension:\/\/ext-id\/export-runner\.html#token=[a-f0-9]+$/,
    );
    expect(created.url).not.toContain('private-note-xyz');
    expect(created.url).not.toContain('anexo-backup');

    const token = extractTokenFromHash(new URL(created.url!).hash)!;
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${token}`)).toBe(true);

    // Content scripts on gemini.google.com MUST be blocked from claiming export jobs.
    await expect(mocks.handler!({ type: 'export:claim', token }, geminiSender)).rejects.toThrow(
      /extension pages/i,
    );
    // Blocked attempt must NOT consume the job.
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${token}`)).toBe(true);

    // Extension-origin runner page claims and immediately deletes the job.
    const claimed = await mocks.handler!({ type: 'export:claim', token }, runnerSender);
    expect(claimed).toEqual({
      kind: 'download',
      filename: 'anexo-backup-2026-12-25.json',
      content: secretPayload,
      mime: 'application/json',
    });
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${token}`)).toBe(false);

    // Second claim with the same token returns null (single-use).
    await expect(mocks.handler!({ type: 'export:claim', token }, runnerSender)).resolves.toBeNull();
  });

  it('opens an active runner tab for export:print and cleans up session storage if tab creation fails', async () => {
    await expect(
      mocks.handler!(
        {
          type: 'export:print',
          payload: {
            html: '<!doctype html><html><body><h1>Chat</h1></body></html>',
            title: 'My Chat',
          },
        },
        geminiSender,
      ),
    ).resolves.toBe(true);

    expect(mocks.tabsCreate).toHaveBeenCalledTimes(1);
    const created = mocks.tabsCreate.mock.calls[0]![0];
    expect(created.active).toBe(true);
    expect(created.url).toMatch(
      /^chrome-extension:\/\/ext-id\/export-runner\.html#token=[a-f0-9]+$/,
    );
    expect(created.url).not.toContain('My Chat');

    // Clear the first job and test tab creation failure rollback.
    mocks.sessionStore.clear();
    mocks.tabsCreate.mockRejectedValueOnce(new Error('Tab creation blocked'));

    await expect(
      mocks.handler!(
        {
          type: 'export:print',
          payload: {
            html: '<!doctype html><html><body><h1>Blocked</h1></body></html>',
          },
        },
        geminiSender,
      ),
    ).rejects.toThrow('Tab creation blocked');

    expect(mocks.sessionStore.size).toBe(0);
  });

  it('automatically expires unclaimed jobs after TTL and rejects expired claims', async () => {
    vi.useFakeTimers();
    const start = 1_700_000_000_000;

    const { token } = await createDownloadExportJob(
      {
        filename: 'anexo-prompts.json',
        content: '{"prompts":[]}',
        mime: 'application/json',
      },
      { now: start, ttlMs: EXPORT_JOB_TTL_MS },
    );

    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${token}`)).toBe(true);

    // Claiming after TTL expires returns null and deletes the record.
    const expiredClaim = await claimExportJob(token, start + EXPORT_JOB_TTL_MS + 1);
    expect(expiredClaim).toBeNull();
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${token}`)).toBe(false);

    // Unclaimed jobs are also cleaned up automatically by the expiry timer.
    const { token: autoToken } = await createDownloadExportJob(
      {
        filename: 'auto-expire.json',
        content: '{}',
        mime: 'application/json',
      },
      { now: start, ttlMs: 5_000 },
    );
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${autoToken}`)).toBe(true);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.sessionStore.has(`${EXPORT_JOB_PREFIX}${autoToken}`)).toBe(false);
  });

  it('rejects malformed download payloads without storing anything', async () => {
    await expect(
      mocks.handler!(
        {
          type: 'export:download',
          payload: { filename: '../escape.json', content: '{}', mime: 'application/json' },
        },
        geminiSender,
      ),
    ).rejects.toThrow(/Invalid export filename/i);
    expect(mocks.sessionStore.size).toBe(0);
    expect(mocks.tabsCreate).not.toHaveBeenCalled();
  });
});

describe('export runner page execution', () => {
  it('claims a download job, scrubs the URL hash, invokes downloadBlob, and closes the tab after delay', async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/export-runner.html#token=abcdef1234567890');

    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
    const triggerDownload = vi.fn();
    const claimJob = vi.fn(async (): Promise<ExportJob> => ({
      kind: 'download',
      filename: 'anexo-prompts.json',
      content: '{"version":1}',
      mime: 'application/json',
    }));

    const result = await runExportRunner({
      claimJob,
      triggerDownload,
      closeDelayMs: 500,
    });

    expect(result).toEqual({ ok: true, kind: 'download', filename: 'anexo-prompts.json' });
    expect(window.location.hash).toBe('');
    expect(claimJob).toHaveBeenCalledWith('abcdef1234567890');
    expect(triggerDownload).toHaveBeenCalledWith(
      'anexo-prompts.json',
      '{"version":1}',
      'application/json',
    );
    expect(closeSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('renders sanitized print HTML without inline scripts, triggers window.print(), and cleans up on afterprint', async () => {
    window.history.replaceState(null, '', '/export-runner.html#token=1234567890abcdef');

    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const html = `<!doctype html>
<html>
<head>
  <title>Exported Chat</title>
  <style>@media print { body { color: #111; } }</style>
</head>
<body>
  <h1>Exported Chat</h1>
  <p>Private note content</p>
  <script>window.__pwned = true;</script>
  <img src="x" onerror="window.__pwned = true" />
</body>
</html>`;

    const claimJob = vi.fn(async (): Promise<ExportJob> => ({
      kind: 'print',
      html,
      title: 'Exported Chat',
    }));

    const result = await runExportRunner({ claimJob });

    expect(result).toEqual({ ok: true, kind: 'print' });
    expect(document.title).toBe('Exported Chat');
    expect(document.body.textContent).toContain('Private note content');
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('[onerror]')).toBeNull();
    expect(document.head.querySelector('style[data-anexo-export-style]')?.textContent).toContain(
      '@media print',
    );
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();

    // afterprint cleans up rendered DOM and closes the tab.
    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.innerHTML).toBe('');
    expect(document.head.querySelector('style[data-anexo-export-style]')).toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('handles missing token, expired jobs, and print failures gracefully', async () => {
    window.history.replaceState(null, '', '/export-runner.html');
    const missing = await runExportRunner({ claimJob: vi.fn() });
    expect(missing).toEqual({ ok: false, reason: 'missing_token' });
    expect(document.body.textContent).toContain('Missing export token');

    window.history.replaceState(null, '', '/export-runner.html#token=deadbeefdeadbeef');
    const notFound = await runExportRunner({ claimJob: vi.fn(async () => null) });
    expect(notFound).toEqual({ ok: false, reason: 'not_found' });
    expect(document.body.textContent).toContain('expired');

    window.history.replaceState(null, '', '/export-runner.html#token=cafebabecafebabe');
    vi.spyOn(window, 'print').mockImplementation(() => {
      throw new Error('Blocked');
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    const failedPrint = await runExportRunner({
      claimJob: vi.fn(async () => ({
        kind: 'print' as const,
        html: '<!doctype html><html><body><p>Hi</p></body></html>',
      })),
    });
    expect(failedPrint).toEqual({ ok: false, reason: 'print_failed' });
    expect(document.body.textContent).toContain('Blocked');
  });

  it('renderPrintDocument preserves styles and strips scripts', () => {
    renderPrintDocument(
      document,
      '<!doctype html><html><head><style>.x{color:red}</style></head><body><section class="message">Safe</section><script>alert(1)</script></body></html>',
      'Custom Title',
    );
    expect(document.title).toBe('Custom Title');
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('.message')?.textContent).toBe('Safe');
    expect(document.head.querySelector('style[data-anexo-export-style]')?.textContent).toContain(
      '.x{color:red}',
    );
  });
});
