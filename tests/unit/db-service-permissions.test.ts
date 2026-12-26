import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  const grantedOrigins = new Set<string>(['https://gemini.google.com/*']);

  const local = {
    get: vi.fn(async (key?: string | string[] | null) => {
      if (key === null || key === undefined) return structuredClone(store);
      if (typeof key === 'string') {
        return key in store ? { [key]: structuredClone(store[key]) } : {};
      }
      const result: Record<string, unknown> = {};
      for (const item of key) {
        if (item in store) result[item] = structuredClone(store[item]);
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) store[key] = structuredClone(value);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }),
  };

  const permissions = {
    getAll: vi.fn(async () => ({ origins: [...grantedOrigins] })),
    remove: vi.fn(async ({ origins = [] }: { origins?: string[] }) => {
      for (const origin of origins) grantedOrigins.delete(origin);
      return true;
    }),
  };

  const runtime = {
    getManifest: vi.fn(() => ({
      host_permissions: ['https://gemini.google.com/*'],
    })),
  };

  return {
    store,
    grantedOrigins,
    local,
    permissions,
    runtime,
    clearApiKey: vi.fn(async () => {}),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: mocks.local,
      session: { remove: vi.fn(async () => {}) },
    },
    permissions: mocks.permissions,
    runtime: mocks.runtime,
  },
}));

vi.mock('../../src/platform/secrets', () => ({
  clearApiKey: mocks.clearApiKey,
}));

vi.mock('../../src/platform/logger', () => ({
  log: mocks.log,
}));

import { dispatchCommand, initDb, resetDbCache } from '../../src/data/db-service';
import { createDefaultDb } from '../../src/data/defaults';
import { DB_KEY } from '../../src/data/keys';

describe('db-service host permission reconciliation', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    mocks.grantedOrigins.clear();
    mocks.grantedOrigins.add('https://gemini.google.com/*');
    resetDbCache();
    mocks.clearApiKey.mockClear();
    mocks.permissions.getAll.mockClear();
    mocks.permissions.getAll.mockImplementation(async () => ({
      origins: [...mocks.grantedOrigins],
    }));
    mocks.permissions.remove.mockClear();
    mocks.permissions.remove.mockImplementation(
      async ({ origins = [] }: { origins?: string[] }) => {
        for (const origin of origins) mocks.grantedOrigins.delete(origin);
        return true;
      },
    );
    mocks.log.warn.mockClear();
    mocks.log.error.mockClear();
  });

  it('revokes prior remote origin when settings/patch switches AI providers', async () => {
    const db = createDefaultDb(1000);
    db.settings.ai.enabled = true;
    db.settings.ai.preset = 'openai';
    db.settings.ai.baseUrl = 'https://api.openai.com/v1';
    mocks.store[DB_KEY] = db;
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('https://api.anthropic.com/*');

    await dispatchCommand({
      kind: 'settings/patch',
      patch: {
        ai: {
          enabled: true,
          preset: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
        },
      },
    });

    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'https://api.anthropic.com/*',
    ]);
  });

  it('revokes all optional origins when settings/patch disables AI (e.g. clearing key)', async () => {
    const db = createDefaultDb(1000);
    db.settings.ai.enabled = true;
    db.settings.ai.baseUrl = 'https://api.openai.com/v1';
    mocks.store[DB_KEY] = db;
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('http://localhost/*');

    await dispatchCommand({
      kind: 'settings/patch',
      patch: {
        ai: { enabled: false, keyHint: null },
      },
    });

    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*', 'http://localhost/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
  });

  it('does not reconcile permissions on non-AI settings/patch commands', async () => {
    mocks.store[DB_KEY] = createDefaultDb(1000);
    mocks.grantedOrigins.add('https://api.openai.com/*');

    await dispatchCommand({
      kind: 'settings/patch',
      patch: { theme: 'dark' },
    });

    expect(mocks.permissions.getAll).not.toHaveBeenCalled();
    expect(mocks.permissions.remove).not.toHaveBeenCalled();
  });

  it('reconciles stale optional origins on db/replace (backup import)', async () => {
    const currentDb = createDefaultDb(1000);
    currentDb.settings.ai.enabled = true;
    currentDb.settings.ai.baseUrl = 'https://api.anthropic.com/v1';
    mocks.store[DB_KEY] = currentDb;
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('https://api.anthropic.com/*');
    mocks.grantedOrigins.add('http://localhost/*');

    const importedDb = createDefaultDb(2000);
    await dispatchCommand({ kind: 'db/replace', db: importedDb });

    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*', 'http://localhost/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'https://api.anthropic.com/*',
    ]);
  });

  it('revokes all optional origins on db/reset while keeping Gemini host permission', async () => {
    const db = createDefaultDb(1000);
    db.settings.ai.enabled = true;
    db.settings.ai.baseUrl = 'http://localhost:11434/v1';
    mocks.store[DB_KEY] = db;
    mocks.grantedOrigins.add('http://localhost/*');
    mocks.grantedOrigins.add('https://api.openai.com/*');

    await dispatchCommand({ kind: 'db/reset' });

    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['http://localhost/*', 'https://api.openai.com/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
  });

  it('still commits db commands and logs errors when permissions API throws', async () => {
    mocks.store[DB_KEY] = createDefaultDb(1000);
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.permissions.remove.mockRejectedValueOnce(new Error('permission removal failed'));

    const next = await dispatchCommand({ kind: 'db/reset' });

    expect(next.settings.ai.enabled).toBe(false);
    expect(mocks.store[DB_KEY]).toEqual(next);
    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to reconcile optional host permissions',
      expect.any(Error),
    );
  });

  it('revokes stale optional origins on initDb() corruption recovery while keeping Gemini host permission', async () => {
    mocks.store[DB_KEY] = { schemaVersion: 1, folders: 'corrupted-not-a-record' };
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('http://localhost/*');

    const db = await initDb();

    expect(db.settings.ai.enabled).toBe(false);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*', 'http://localhost/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
  });

  it('skips host permission reconciliation on normal first-run initDb()', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');

    const db = await initDb();

    expect(db.settings.ai.enabled).toBe(false);
    expect(mocks.permissions.getAll).not.toHaveBeenCalled();
    expect(mocks.permissions.remove).not.toHaveBeenCalled();
  });

  it('still completes initDb() corruption recovery when permissions API throws', async () => {
    mocks.store[DB_KEY] = 'not-a-valid-db';
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.permissions.remove.mockRejectedValueOnce(new Error('permission removal failed'));

    const db = await initDb();

    expect(db.settings.ai.enabled).toBe(false);
    expect(mocks.store[DB_KEY]).toEqual(db);
    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to reconcile optional host permissions',
      expect.any(Error),
    );
  });
});
