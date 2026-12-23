import { browser } from 'wxt/browser';
import { SECRETS_IDB_NAME, SECRETS_IDB_STORE, SESSION_SECRET_KEY } from '@/data/keys';

const API_KEY_ENTRY = 'aiApiKey';

function openSecretsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SECRETS_IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SECRETS_IDB_STORE)) {
        db.createObjectStore(SECRETS_IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the secrets store'));
    request.onblocked = () => reject(new Error('The secrets store is blocked by another tab'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openSecretsDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(SECRETS_IDB_STORE, mode);
      const request = run(transaction.objectStore(SECRETS_IDB_STORE));
      let result: T;
      let hasResult = false;
      request.onsuccess = () => {
        result = request.result;
        hasResult = true;
      };
      request.onerror = () => reject(request.error ?? new Error('Secrets store request failed'));
      transaction.oncomplete = () => resolve(hasResult ? result : (undefined as T));
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Secrets transaction failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Secrets transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function readDeviceKey(): Promise<string | null> {
  try {
    const value = await withStore<unknown>('readonly', (store) => store.get(API_KEY_ENTRY));
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function writeDeviceKey(key: string): Promise<void> {
  await withStore('readwrite', (store) => store.put(key, API_KEY_ENTRY));
}

async function deleteDeviceKey(): Promise<void> {
  await withStore('readwrite', (store) => store.delete(API_KEY_ENTRY));
}

export type KeyStorage = 'device' | 'session';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function restrictSessionSecretAccess(): Promise<void> {
  await browser.storage?.session?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
}

export async function saveApiKey(key: string, storage: KeyStorage): Promise<void> {
  const trimmed = key.trim();
  if (!trimmed) throw new Error('API key cannot be empty');

  if (storage === 'session') {
    await restrictSessionSecretAccess();
    await browser.storage.session.set({ [SESSION_SECRET_KEY]: trimmed });
    const [cleanup] = await Promise.allSettled([deleteDeviceKey()]);
    if (cleanup.status === 'rejected') {
      throw new Error(
        `Saved API key to session storage, but cleanup of previous device storage failed (${errorMessage(cleanup.reason)}). Retry clearing the key.`,
      );
    }
    return;
  }

  await writeDeviceKey(trimmed);
  const [cleanup] = await Promise.allSettled([
    Promise.resolve().then(() => browser.storage.session.remove(SESSION_SECRET_KEY)),
  ]);
  if (cleanup.status === 'rejected') {
    throw new Error(
      `Saved API key to device storage, but cleanup of previous session storage failed (${errorMessage(cleanup.reason)}). Retry clearing the key.`,
    );
  }
}

export async function getApiKey(storage: KeyStorage): Promise<string | null> {
  if (storage === 'session') {
    try {
      const result = await browser.storage.session.get(SESSION_SECRET_KEY);
      const value = result[SESSION_SECRET_KEY];
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }
  return readDeviceKey();
}

export async function hasApiKey(storage: KeyStorage): Promise<boolean> {
  return (await getApiKey(storage)) !== null;
}

export async function clearApiKey(): Promise<void> {
  const [deviceResult, sessionResult] = await Promise.allSettled([
    deleteDeviceKey(),
    Promise.resolve().then(() => browser.storage.session.remove(SESSION_SECRET_KEY)),
  ]);
  const failures: string[] = [];
  if (deviceResult.status === 'rejected') {
    failures.push(`device storage: ${errorMessage(deviceResult.reason)}`);
  }
  if (sessionResult.status === 'rejected') {
    failures.push(`session storage: ${errorMessage(sessionResult.reason)}`);
  }
  if (failures.length > 0) {
    throw new Error(`Failed to clear API key (${failures.join('; ')})`);
  }
}

export function apiKeyHint(key: string): string {
  return key.trim().slice(-4);
}
