import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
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
  return {
    store,
    local,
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
  },
}));

vi.mock('../../src/platform/secrets', () => ({
  clearApiKey: mocks.clearApiKey,
}));

vi.mock('../../src/platform/logger', () => ({
  log: mocks.log,
}));

import { dispatchCommand, resetDbCache } from '../../src/data/db-service';
import { createDefaultDb } from '../../src/data/defaults';
import { BACKUP_PREFIX, DB_KEY, MAX_BACKUPS } from '../../src/data/keys';

describe('db-service', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    resetDbCache();
    mocks.clearApiKey.mockClear();
    mocks.local.get.mockClear();
    mocks.local.set.mockClear();
    mocks.local.remove.mockClear();
    mocks.log.error.mockClear();
  });

  it('clears the persisted conversation cache when db/reset succeeds', async () => {
    mocks.store['anexo:db'] = createDefaultDb(1000);
    mocks.store['anexo:gemini-conversation-cache'] = {
      ghost: { id: 'ghost', title: 'Deleted chat', lastSeen: 1000 },
    };

    await dispatchCommand({ kind: 'db/reset' });

    expect(mocks.store['anexo:gemini-conversation-cache']).toBeUndefined();
    expect(mocks.clearApiKey).toHaveBeenCalledTimes(1);
  });

  it('removes pre-existing backups and writes no new backup key on db/reset', async () => {
    mocks.store[DB_KEY] = createDefaultDb(1000);
    mocks.store[`${BACKUP_PREFIX}1700000000001`] = createDefaultDb(100);
    mocks.store[`${BACKUP_PREFIX}1700000000002`] = createDefaultDb(200);
    mocks.store[`${BACKUP_PREFIX}1700000000003`] = createDefaultDb(300);

    await dispatchCommand({ kind: 'db/reset' });

    const remainingBackups = Object.keys(mocks.store).filter((key) =>
      key.startsWith(BACKUP_PREFIX),
    );
    expect(remainingBackups).toEqual([]);
    const writtenBackupKeys = mocks.local.set.mock.calls.flatMap((call) =>
      Object.keys(call[0]).filter((key) => key.startsWith(BACKUP_PREFIX)),
    );
    expect(writtenBackupKeys).toEqual([]);
  });

  it('still clears API key and conversation cache when backup cleanup fails during db/reset', async () => {
    mocks.store[DB_KEY] = createDefaultDb(1000);
    mocks.store[`${BACKUP_PREFIX}1700000000001`] = createDefaultDb(100);
    mocks.store['anexo:gemini-conversation-cache'] = {
      ghost: { id: 'ghost', title: 'Deleted chat', lastSeen: 1000 },
    };

    const defaultGet = mocks.local.get.getMockImplementation()!;
    mocks.local.get.mockImplementation(async (key?: string | string[] | null) => {
      if (key === null) throw new Error('storage read failed');
      return defaultGet(key);
    });

    try {
      await dispatchCommand({ kind: 'db/reset' });
    } finally {
      mocks.local.get.mockImplementation(defaultGet);
    }

    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to clear backups during db/reset',
      expect.any(Error),
    );
    expect(mocks.clearApiKey).toHaveBeenCalledTimes(1);
    expect(mocks.store['anexo:gemini-conversation-cache']).toBeUndefined();
  });

  it('preserves backup creation and prunes to MAX_BACKUPS on db/replace', async () => {
    const previousDb = createDefaultDb(1000);
    previousDb.revision = 5;
    mocks.store[DB_KEY] = previousDb;
    mocks.store[`${BACKUP_PREFIX}1700000000001`] = createDefaultDb(100);
    mocks.store[`${BACKUP_PREFIX}1700000000002`] = createDefaultDb(200);
    mocks.store[`${BACKUP_PREFIX}1700000000003`] = createDefaultDb(300);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000004);
    try {
      await dispatchCommand({ kind: 'db/replace', db: createDefaultDb(2000) });
    } finally {
      nowSpy.mockRestore();
    }

    const remainingBackups = Object.keys(mocks.store)
      .filter((key) => key.startsWith(BACKUP_PREFIX))
      .sort();
    expect(remainingBackups).toHaveLength(MAX_BACKUPS);
    expect(remainingBackups).toEqual([
      `${BACKUP_PREFIX}1700000000002`,
      `${BACKUP_PREFIX}1700000000003`,
      `${BACKUP_PREFIX}1700000000004`,
    ]);
    expect(mocks.store[`${BACKUP_PREFIX}1700000000004`]).toEqual(previousDb);
  });

  it('rejects null and undefined db/replace payloads without modifying db or backups', async () => {
    const previousDb = createDefaultDb(1000);
    previousDb.revision = 5;
    mocks.store[DB_KEY] = previousDb;
    mocks.store[`${BACKUP_PREFIX}1700000000001`] = createDefaultDb(100);
    mocks.store[`${BACKUP_PREFIX}1700000000002`] = createDefaultDb(200);
    mocks.store[`${BACKUP_PREFIX}1700000000003`] = createDefaultDb(300);

    for (const invalidPayload of [null, undefined]) {
      await expect(
        dispatchCommand({ kind: 'db/replace', db: invalidPayload as never }),
      ).rejects.toThrow(/payload is required/i);
    }

    expect(mocks.store[DB_KEY]).toEqual(previousDb);
    expect(
      Object.keys(mocks.store)
        .filter((key) => key.startsWith(BACKUP_PREFIX))
        .sort(),
    ).toEqual([
      `${BACKUP_PREFIX}1700000000001`,
      `${BACKUP_PREFIX}1700000000002`,
      `${BACKUP_PREFIX}1700000000003`,
    ]);
    expect(mocks.local.set).not.toHaveBeenCalled();
    expect(mocks.local.remove).not.toHaveBeenCalled();
  });

  it('rejects schema-invalid db/replace payloads before rotating or evicting backups', async () => {
    const previousDb = createDefaultDb(1000);
    previousDb.revision = 5;
    mocks.store[DB_KEY] = previousDb;
    const backup1 = createDefaultDb(100);
    const backup2 = createDefaultDb(200);
    const backup3 = createDefaultDb(300);
    mocks.store[`${BACKUP_PREFIX}1700000000001`] = backup1;
    mocks.store[`${BACKUP_PREFIX}1700000000002`] = backup2;
    mocks.store[`${BACKUP_PREFIX}1700000000003`] = backup3;

    const invalidPayloads: unknown[] = [
      'not-an-object',
      ['array'],
      { schemaVersion: 1, folders: 'not-a-record' },
      { schemaVersion: 999 },
    ];

    for (const invalidPayload of invalidPayloads) {
      await expect(
        dispatchCommand({ kind: 'db/replace', db: invalidPayload as never }),
      ).rejects.toThrow();
    }

    expect(mocks.store[DB_KEY]).toEqual(previousDb);
    expect(
      Object.keys(mocks.store)
        .filter((key) => key.startsWith(BACKUP_PREFIX))
        .sort(),
    ).toEqual([
      `${BACKUP_PREFIX}1700000000001`,
      `${BACKUP_PREFIX}1700000000002`,
      `${BACKUP_PREFIX}1700000000003`,
    ]);
    expect(mocks.store[`${BACKUP_PREFIX}1700000000001`]).toEqual(backup1);
    expect(mocks.store[`${BACKUP_PREFIX}1700000000002`]).toEqual(backup2);
    expect(mocks.store[`${BACKUP_PREFIX}1700000000003`]).toEqual(backup3);
    expect(mocks.local.set).not.toHaveBeenCalled();
    expect(mocks.local.remove).not.toHaveBeenCalled();
  });
});
