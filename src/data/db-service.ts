import { browser } from 'wxt/browser';
import { clearConversationCache } from '@/gemini/conversation-cache';
import { log } from '@/platform/logger';
import { reconcileHostPermissions } from '@/platform/permissions';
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

async function readStored(): Promise<{ db: AnexoDb; existed: boolean; recovered: boolean }> {
  const stored = await browser.storage.local.get(DB_KEY);
  const raw = stored[DB_KEY];
  try {
    return {
      db: normalizeDb(raw) ?? createDefaultDb(),
      existed: raw !== undefined,
      recovered: false,
    };
  } catch (error) {
    if (error instanceof DbTooNewError) {
      log.error('Stored Anexo data was created by a newer version; refusing to overwrite', error);
      throw error;
    }
    log.error('Stored Anexo data could not be read; preserving a backup and starting clean', error);
    await backupRaw(raw);
    return { db: createDefaultDb(), existed: raw !== undefined, recovered: true };
  }
}

async function backupRaw(raw: unknown): Promise<void> {
  if (raw === undefined) return;
  try {
    await pruneBackups(MAX_BACKUPS - 1);
    await browser.storage.local.set({ [`${BACKUP_PREFIX}${Date.now()}`]: raw });
  } catch (error) {
    log.error('Failed to write Anexo backup', error);
  }
}

async function pruneBackups(keep: number = MAX_BACKUPS): Promise<void> {
  const all = await browser.storage.local.get(null);
  const keys = Object.keys(all)
    .filter((key) => key.startsWith(BACKUP_PREFIX))
    .sort();
  const excess = keys.slice(0, Math.max(0, keys.length - Math.max(0, keep)));
  if (excess.length > 0) await browser.storage.local.remove(excess);
}

export async function initDb(): Promise<AnexoDb> {
  return enqueue(async () => {
    if (cached) return cached;
    const { db, existed, recovered } = await readStored();
    if (!existed || recovered) {
      await browser.storage.local.set({ [DB_KEY]: db });
    }
    if (recovered) {
      await reconcileHostPermissions(db.settings.ai);
    }
    cached = db;
    return db;
  });
}

export async function getDb(): Promise<AnexoDb> {
  if (cached) return cached;
  return initDb();
}

function shouldReconcileHostPermissions(command: DbCommand): boolean {
  if (command.kind === 'db/reset' || command.kind === 'db/replace') return true;
  if (command.kind === 'settings/patch') return command.patch.ai !== undefined;
  if (command.kind === 'batch/apply') {
    return command.commands.some((subcommand) => shouldReconcileHostPermissions(subcommand));
  }
  return false;
}

export async function dispatchCommand(command: DbCommand): Promise<AnexoDb> {
  return enqueue(async () => {
    const current = cached ?? (await readStored()).db;
    let sanitizedCommand = command;
    if (command.kind === 'db/replace') {
      const normalized = normalizeDb(command.db);
      if (!normalized) {
        throw new Error('Replacement database payload is required');
      }
      sanitizedCommand = { ...command, db: normalized };
    }
    const next = applyCommand(current, sanitizedCommand);
    next.revision = current.revision + 1;
    next.updatedAt = Date.now();
    const validated = DbSchema.parse(next);
    if (command.kind === 'db/replace') {
      await backupRaw(current);
    }
    await browser.storage.local.set({ [DB_KEY]: validated });
    cached = validated;
    if (command.kind === 'db/reset') {
      await pruneBackups(0).catch((error) => {
        log.error('Failed to clear backups during db/reset', error);
      });
      await clearApiKey().catch((error) => {
        log.error('Failed to clear API key during db/reset', error);
      });
      await clearConversationCache();
    }
    if (shouldReconcileHostPermissions(command)) {
      await reconcileHostPermissions(validated.settings.ai);
    }
    return validated;
  });
}

/** Test-only: reset the in-memory cache so a fresh storage read happens. */
export function resetDbCache(): void {
  cached = null;
}
