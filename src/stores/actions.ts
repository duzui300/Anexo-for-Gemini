import { applyCommand, type DbCommand } from '@/data/commands';
import { dispatchDbCommand } from '@/data/repository';
import type { AnexoDb, DeepPartial, LocalFlags, Settings } from '@/data/schema';
import { clearConversationCache } from '@/gemini/conversation-cache';
import { useDbStore } from './db-store';

interface PendingCommand {
  id: number;
  epoch: number;
  command: DbCommand;
}

let nextPendingId = 1;
let currentEpoch = 0;
let baseDb: AnexoDb | null = null;
let pending: PendingCommand[] = [];
let dispatchQueue: Promise<unknown> = Promise.resolve();

function enqueueDispatch(command: DbCommand): Promise<AnexoDb> {
  const run = dispatchQueue.then(
    () => dispatchDbCommand(command),
    () => dispatchDbCommand(command),
  );
  dispatchQueue = run.catch(() => {});
  return run;
}

function canApplyOptimistically(command: DbCommand): boolean {
  return command.kind !== 'db/reset' && command.kind !== 'db/replace';
}

function replayPending(root: AnexoDb): AnexoDb {
  let current = root;
  for (const entry of pending) {
    try {
      current = applyCommand(current, entry.command);
    } catch {
      // Skip commands that cannot apply to the updated base; background remains authoritative.
    }
  }
  return current;
}

export async function dispatchAndCommit(command: DbCommand): Promise<AnexoDb> {
  if (!canApplyOptimistically(command)) {
    const resetEpoch = ++currentEpoch;
    pending = [];
    baseDb = null;
    const next = await enqueueDispatch(command);
    if (resetEpoch === currentEpoch) {
      if (pending.length === 0) {
        baseDb = null;
        useDbStore.getState().setDb(next);
      } else {
        baseDb = next;
        useDbStore.setState({ db: replayPending(next) });
      }
    }
    return next;
  }

  const entry: PendingCommand = { id: nextPendingId++, epoch: currentEpoch, command };
  if (pending.length === 0) {
    baseDb = useDbStore.getState().db;
  }

  let optimisticApplied = false;
  try {
    const optimistic = applyCommand(useDbStore.getState().db, command);
    pending = [...pending, entry];
    optimisticApplied = true;
    useDbStore.setState({ db: optimistic });
  } catch {
    // Let the background command handler validate and return the authoritative error.
  }

  try {
    const authoritative = await enqueueDispatch(command);
    if (entry.epoch !== currentEpoch) {
      return authoritative;
    }
    if (optimisticApplied) {
      pending = pending.filter((item) => item.id !== entry.id);
      baseDb = pending.length === 0 ? null : authoritative;
      const resolved = pending.length === 0 ? authoritative : replayPending(authoritative);
      useDbStore.setState({ db: resolved });
    } else if (pending.length > 0) {
      baseDb = authoritative;
      useDbStore.setState({ db: replayPending(authoritative) });
    } else {
      useDbStore.getState().setDb(authoritative);
    }
    return authoritative;
  } catch (error) {
    if (entry.epoch !== currentEpoch) {
      throw error;
    }
    if (optimisticApplied) {
      pending = pending.filter((item) => item.id !== entry.id);
      if (baseDb !== null) {
        const rolledBack = pending.length === 0 ? baseDb : replayPending(baseDb);
        useDbStore.setState({ db: rolledBack });
      }
      if (pending.length === 0) baseDb = null;
    }
    throw error;
  }
}

export async function updateSettings(patch: DeepPartial<Settings>): Promise<void> {
  await dispatchAndCommit({ kind: 'settings/patch', patch });
}

export async function updateFlags(patch: Partial<LocalFlags>): Promise<void> {
  await dispatchAndCommit({ kind: 'flags/patch', patch });
}

export async function resetData(): Promise<void> {
  await dispatchAndCommit({ kind: 'db/reset' });
  await clearConversationCache();
}
