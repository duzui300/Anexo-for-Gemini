import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECRETS_IDB_NAME, SECRETS_IDB_STORE, SESSION_SECRET_KEY } from '@/data/keys';

interface SessionStorageMock {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  setAccessLevel?: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => {
  const sessionData: Record<string, unknown> = {};
  const session: SessionStorageMock = {
    get: vi.fn(async (key: string) => (key in sessionData ? { [key]: sessionData[key] } : {})),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(sessionData, items);
    }),
    remove: vi.fn(async (key: string) => {
      delete sessionData[key];
    }),
    setAccessLevel: vi.fn(async () => undefined),
  };

  return { sessionData, session };
});

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      session: mocks.session,
    },
  },
}));

import {
  apiKeyHint,
  clearApiKey,
  getApiKey,
  hasApiKey,
  restrictSessionSecretAccess,
  saveApiKey,
} from '@/platform/secrets';

type OpenMode = 'success' | 'error' | 'error-null' | 'blocked';
type OpMode = 'success' | 'request-error' | 'tx-error' | 'tx-abort';

interface FakeIdbControl {
  data: Map<string, unknown>;
  stores: Set<string>;
  openMode: OpenMode;
  openError: Error;
  deleteMode: OpMode;
  putMode: OpMode;
  getMode: OpMode;
  opError: Error;
  closeCount: number;
  openCalls: Array<{ name: string; version: number | undefined }>;
  indexedDB: IDBFactory;
}

function createFakeIdb(): FakeIdbControl {
  const control: FakeIdbControl = {
    data: new Map<string, unknown>(),
    stores: new Set<string>(),
    openMode: 'success',
    openError: new Error('IndexedDB open failed'),
    deleteMode: 'success',
    putMode: 'success',
    getMode: 'success',
    opError: new Error('IndexedDB operation failed'),
    closeCount: 0,
    openCalls: [],
    indexedDB: {} as IDBFactory,
  };

  const makeRequest = (
    mode: OpMode,
    run: () => unknown,
    tx: {
      error: Error | null;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
    },
  ): IDBRequest => {
    const req: {
      result: unknown;
      error: Error | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    } = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };

    queueMicrotask(() => {
      if (mode === 'request-error') {
        req.error = control.opError;
        req.onerror?.();
        return;
      }
      if (mode === 'tx-error') {
        tx.error = control.opError;
        tx.onerror?.();
        return;
      }
      if (mode === 'tx-abort') {
        tx.error = control.opError;
        tx.onabort?.();
        return;
      }
      req.result = run();
      req.onsuccess?.();
      tx.oncomplete?.();
    });

    return req as unknown as IDBRequest;
  };

  control.indexedDB = {
    open(name: string, version?: number) {
      control.openCalls.push({ name, version });
      const openReq: {
        result: unknown;
        error: Error | null;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
        onblocked: (() => void) | null;
      } = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      const fakeDb = {
        objectStoreNames: {
          contains: (storeName: string) => control.stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          control.stores.add(storeName);
          return {};
        },
        transaction: (_storeName: string, _mode: IDBTransactionMode) => {
          const tx = {
            error: null as Error | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => ({
              get: (key: string) => makeRequest(control.getMode, () => control.data.get(key), tx),
              put: (value: unknown, key: string) =>
                makeRequest(
                  control.putMode,
                  () => {
                    control.data.set(key, value);
                    return key;
                  },
                  tx,
                ),
              delete: (key: string) =>
                makeRequest(
                  control.deleteMode,
                  () => {
                    control.data.delete(key);
                    return undefined;
                  },
                  tx,
                ),
            }),
          };
          return tx;
        },
        close: () => {
          control.closeCount += 1;
        },
      };

      queueMicrotask(() => {
        if (control.openMode === 'error') {
          openReq.error = control.openError;
          openReq.onerror?.();
          return;
        }
        if (control.openMode === 'error-null') {
          openReq.error = null;
          openReq.onerror?.();
          return;
        }
        if (control.openMode === 'blocked') {
          openReq.onblocked?.();
          return;
        }
        openReq.result = fakeDb;
        if (!control.stores.has(SECRETS_IDB_STORE)) {
          openReq.onupgradeneeded?.();
        }
        openReq.onsuccess?.();
      });

      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return control;
}

describe('secrets', () => {
  let idb: FakeIdbControl;
  const originalIndexedDb = globalThis.indexedDB;

  beforeEach(() => {
    idb = createFakeIdb();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: idb.indexedDB,
      writable: true,
      configurable: true,
    });

    for (const key of Object.keys(mocks.sessionData)) delete mocks.sessionData[key];
    mocks.session.get.mockReset();
    mocks.session.get.mockImplementation(async (key: string) =>
      key in mocks.sessionData ? { [key]: mocks.sessionData[key] } : {},
    );
    mocks.session.set.mockReset();
    mocks.session.set.mockImplementation(async (items: Record<string, unknown>) => {
      Object.assign(mocks.sessionData, items);
    });
    mocks.session.remove.mockReset();
    mocks.session.remove.mockImplementation(async (key: string) => {
      delete mocks.sessionData[key];
    });
    mocks.session.setAccessLevel = vi.fn(async () => undefined);
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIndexedDb,
      writable: true,
      configurable: true,
    });
  });

  it('round-trips API keys in device storage and clears session storage', async () => {
    mocks.sessionData[SESSION_SECRET_KEY] = 'old-session-key';

    await saveApiKey('  sk-device-1234  ', 'device');

    expect(idb.openCalls[0]).toEqual({ name: SECRETS_IDB_NAME, version: 1 });
    expect(idb.stores.has(SECRETS_IDB_STORE)).toBe(true);
    expect(await getApiKey('device')).toBe('sk-device-1234');
    expect(await hasApiKey('device')).toBe(true);
    expect(mocks.session.remove).toHaveBeenCalledWith(SESSION_SECRET_KEY);
    expect(mocks.sessionData[SESSION_SECRET_KEY]).toBeUndefined();
    expect(idb.closeCount).toBeGreaterThan(0);

    await clearApiKey();
    expect(await getApiKey('device')).toBeNull();
    expect(await hasApiKey('device')).toBe(false);
  });

  it('round-trips API keys in session storage, enforces TRUSTED_CONTEXTS, and clears device storage', async () => {
    await saveApiKey('sk-old-device', 'device');

    await saveApiKey('  sk-session-5678  ', 'session');

    expect(mocks.session.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: 'TRUSTED_CONTEXTS',
    });
    expect(await getApiKey('session')).toBe('sk-session-5678');
    expect(await hasApiKey('session')).toBe(true);
    expect(await getApiKey('device')).toBeNull();

    await clearApiKey();
    expect(await getApiKey('session')).toBeNull();
    expect(await hasApiKey('session')).toBe(false);
  });

  it('rejects empty or whitespace-only API keys', async () => {
    await expect(saveApiKey('   ', 'device')).rejects.toThrow(/cannot be empty/i);
    await expect(saveApiKey('', 'session')).rejects.toThrow(/cannot be empty/i);
  });

  it('returns the trimmed last 4 characters from apiKeyHint', () => {
    expect(apiKeyHint('  sk-test-abcd  ')).toBe('abcd');
    expect(apiKeyHint('xy')).toBe('xy');
  });

  it('restricts session secret access level and works when setAccessLevel is absent', async () => {
    await restrictSessionSecretAccess();
    expect(mocks.session.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: 'TRUSTED_CONTEXTS',
    });

    delete mocks.session.setAccessLevel;
    await expect(restrictSessionSecretAccess()).resolves.toBeUndefined();
    await expect(saveApiKey('sk-no-access-level', 'session')).resolves.toBeUndefined();
    expect(await getApiKey('session')).toBe('sk-no-access-level');
  });

  it('propagates setAccessLevel rejections from restrictSessionSecretAccess', async () => {
    mocks.session.setAccessLevel = vi.fn(async () => {
      throw new Error('setAccessLevel denied');
    });

    await expect(restrictSessionSecretAccess()).rejects.toThrow('setAccessLevel denied');
  });

  it('rejects on IndexedDB onerror and onblocked, while read paths return null/false', async () => {
    idb.openMode = 'error';
    idb.openError = new Error('disk I/O error');

    await expect(saveApiKey('sk-err', 'device')).rejects.toThrow('disk I/O error');
    await expect(clearApiKey()).rejects.toThrow(/device storage: disk I\/O error/);
    expect(await getApiKey('device')).toBeNull();
    expect(await hasApiKey('device')).toBe(false);

    idb.openMode = 'error-null';
    await expect(saveApiKey('sk-err-null', 'device')).rejects.toThrow(
      'Could not open the secrets store',
    );

    idb.openMode = 'blocked';
    await expect(saveApiKey('sk-blocked', 'device')).rejects.toThrow(
      'The secrets store is blocked by another tab',
    );
    await expect(clearApiKey()).rejects.toThrow(
      /device storage: The secrets store is blocked by another tab/,
    );
  });

  it('returns null from getApiKey(session) when session storage get fails', async () => {
    mocks.session.get.mockRejectedValueOnce(new Error('session unavailable'));
    expect(await getApiKey('session')).toBeNull();
    expect(await hasApiKey('session')).toBe(false);
  });

  it('clearApiKey propagates device failure while still clearing session storage', async () => {
    mocks.sessionData[SESSION_SECRET_KEY] = 'sk-session-live';
    idb.deleteMode = 'request-error';
    idb.opError = new Error('device delete failed');

    await expect(clearApiKey()).rejects.toThrow(/device storage: device delete failed/);
    expect(mocks.session.remove).toHaveBeenCalledWith(SESSION_SECRET_KEY);
    expect(mocks.sessionData[SESSION_SECRET_KEY]).toBeUndefined();
  });

  it('clearApiKey propagates session failure while still clearing device storage', async () => {
    await saveApiKey('sk-device-live', 'device');
    mocks.session.remove.mockRejectedValueOnce(new Error('session remove failed'));

    await expect(clearApiKey()).rejects.toThrow(/session storage: session remove failed/);
    expect(await getApiKey('device')).toBeNull();
  });

  it('clearApiKey aggregates errors when both backends fail', async () => {
    idb.openMode = 'blocked';
    mocks.session.remove.mockRejectedValueOnce(new Error('session quota error'));

    let caught: unknown;
    try {
      await clearApiKey();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('device storage: The secrets store is blocked by another tab');
    expect(message).toContain('session storage: session quota error');
  });

  it('saveApiKey propagates device cleanup failure when saving to session storage', async () => {
    await saveApiKey('sk-old-device', 'device');
    idb.deleteMode = 'tx-abort';
    idb.opError = new Error('device tx aborted');

    await expect(saveApiKey('sk-new-session', 'session')).rejects.toThrow(
      /cleanup.*device storage.*device tx aborted/i,
    );
    expect(await getApiKey('session')).toBe('sk-new-session');
  });

  it('saveApiKey propagates session cleanup failure when saving to device storage', async () => {
    mocks.session.remove.mockRejectedValueOnce(new Error('session clear failed'));

    await expect(saveApiKey('sk-new-device', 'device')).rejects.toThrow(
      /cleanup.*session storage.*session clear failed/i,
    );
    expect(await getApiKey('device')).toBe('sk-new-device');
  });
});
