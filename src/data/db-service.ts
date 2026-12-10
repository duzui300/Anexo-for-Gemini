import { browser } from 'wxt/browser';
import { log } from '@/platform/logger';
import { clearApiKey } from '@/platform/secrets';
import { applyCommand, type DbCommand } from './commands';
import { createDefaultDb } from './defaults';
import { BACKUP_PREFIX, DB_KEY, MAX_BACKUPS } from './keys';
import { DbTooNewError, normalizeDb } from './migrations';
import { DbSchema, type AnexoDb } from './schema';

let cached: AnexoDb | null = null;
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readStored(): Promise<{ db: AnexoDb; existed: boolean }> {
  const stored = await browser.storage.local.get(DB_KEY);
  const raw = stored[DB_KEY];
  try {
    return { db: normalizeDb(raw) ?? createDefaultDb(), existed: raw !== undefined };
  } catch (error) {
    if (error instanceof DbTooNewError) {
      log.error('Stored Anexo data was created by a newer version; refusing to overwrite', error);
      throw error;
    }
    log.error('Stored Anexo data could not be read; preserving a backup and starting clean', error);
    await backupRaw(raw);
    return { db: createDefaultDb(), existed: raw !== undefined };
  }
}

async function backupRaw(raw: unknown): Promise<void> {
  if (raw === undefined) return;
  try {
    await browser.storage.local.set({ [`${BACKUP_PREFIX}${Date.now()}`]: raw });
    await pruneBackups();
  } catch (error) {
    log.error('Failed to write Anexo backup', error);
  }
}

async function pruneBackups(): Promise<void> {
  const all = await browser.storage.local.get(null);
  const keys = Object.keys(all)
    .filter((key) => key.startsWith(BACKUP_PREFIX))
    .sort();
  const excess = keys.slice(0, Math.max(0, keys.length - MAX_BACKUPS));
  if (excess.length > 0) await browser.storage.local.remove(excess);
}

export async function initDb(): Promise<AnexoDb> {
  return enqueue(async () => {
    const { db, existed } = await readStored();
    if (!existed) {
      await browser.storage.local.set({ [DB_KEY]: db });
    }
    cached = db;
    return db;
  });
}

export async function getDb(): Promise<AnexoDb> {
  if (cached) return cached;
  return initDb();
}

export async function dispatchCommand(command: DbCommand): Promise<AnexoDb> {
  return enqueue(async () => {
    const current = cached ?? (await readStored()).db;
    if (command.kind === 'db/replace' || command.kind === 'db/reset') {
      await backupRaw(current);
    }
    const next = applyCommand(current, command);
    next.revision = current.revision + 1;
    next.updatedAt = Date.now();
    const validated = DbSchema.parse(next);
    await browser.storage.local.set({ [DB_KEY]: validated });
    cached = validated;
    if (command.kind === 'db/reset') {
      await clearApiKey().catch((error) => {
        log.error('Failed to clear API key during db/reset', error);
      });
    }
    return validated;
  });
}

/** Test-only: reset the in-memory cache so a fresh storage read happens. */
export function resetDbCache(): void {
  cached = null;
}
