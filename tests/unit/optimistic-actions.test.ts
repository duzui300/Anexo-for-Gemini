import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDb } from '../../src/data/defaults';
import { applyCommand, type DbCommand } from '../../src/data/commands';
import type { AnexoDb, Folder } from '../../src/data/schema';
import { useDbStore } from '../../src/stores/db-store';

const mockDispatch = vi.fn<(command: DbCommand) => Promise<AnexoDb>>();

vi.mock('../../src/data/repository', () => ({
  dispatchDbCommand: (command: DbCommand) => mockDispatch(command),
}));

import { dispatchAndCommit } from '../../src/stores/actions';

function makeFolder(id: string, name = id): Folder {
  return { id, name, color: null, parentId: null, order: 100, createdAt: 1, updatedAt: 1 };
}

describe('optimistic dispatchAndCommit', () => {
  beforeEach(() => {
    mockDispatch.mockReset();
    useDbStore.setState({ db: createDefaultDb(1000), hydrated: true });
  });

  it('applies state optimistically before background resolves and commits authoritative result', async () => {
    let resolveBg!: (db: AnexoDb) => void;
    const bgPromise = new Promise<AnexoDb>((resolve) => {
      resolveBg = resolve;
    });
    mockDispatch.mockReturnValueOnce(bgPromise);

    const cmd: DbCommand = { kind: 'folder/create', folder: makeFolder('f1', 'Work') };
    const promise = dispatchAndCommit(cmd);

    expect(useDbStore.getState().db.folders.f1?.name).toBe('Work');

    const authoritative = applyCommand(createDefaultDb(1000), cmd);
    resolveBg(authoritative);
    await promise;

    expect(useDbStore.getState().db.folders.f1?.name).toBe('Work');
    expect(useDbStore.getState().db.revision).toBe(authoritative.revision);
  });

  it('rolls back cleanly when a command rejects', async () => {
    let rejectBg!: (err: Error) => void;
    const bgPromise = new Promise<AnexoDb>((_, reject) => {
      rejectBg = reject;
    });
    mockDispatch.mockReturnValueOnce(bgPromise);

    const cmd: DbCommand = { kind: 'folder/create', folder: makeFolder('f2', 'Temp') };
    const promise = dispatchAndCommit(cmd);

    expect(useDbStore.getState().db.folders.f2?.name).toBe('Temp');

    rejectBg(new Error('storage quota exceeded'));
    await expect(promise).rejects.toThrow(/quota/);

    expect(useDbStore.getState().db.folders.f2).toBeUndefined();
    expect(useDbStore.getState().db.revision).toBe(0);
  });

  it('rolls back only the failed command when two optimistic commands overlap', async () => {
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (db: AnexoDb) => void;
    mockDispatch
      .mockReturnValueOnce(
        new Promise<AnexoDb>((_, reject) => {
          rejectFirst = reject;
        }),
      )
      .mockReturnValueOnce(
        new Promise<AnexoDb>((resolve) => {
          resolveSecond = resolve;
        }),
      );

    const cmd1: DbCommand = { kind: 'folder/create', folder: makeFolder('f1', 'Fails') };
    const cmd2: DbCommand = { kind: 'folder/create', folder: makeFolder('f2', 'Succeeds') };

    const p1 = dispatchAndCommit(cmd1);
    const p2 = dispatchAndCommit(cmd2);

    expect(useDbStore.getState().db.folders.f1).toBeDefined();
    expect(useDbStore.getState().db.folders.f2).toBeDefined();

    rejectFirst(new Error('first failed'));
    await expect(p1).rejects.toThrow(/first failed/);

    expect(useDbStore.getState().db.folders.f1).toBeUndefined();
    expect(useDbStore.getState().db.folders.f2?.name).toBe('Succeeds');

    const authoritative = applyCommand(createDefaultDb(1000), cmd2);
    resolveSecond(authoritative);
    await p2;

    expect(useDbStore.getState().db.folders.f1).toBeUndefined();
    expect(useDbStore.getState().db.folders.f2?.name).toBe('Succeeds');
  });

  it('serializes background dispatches and does not let stale commands overwrite db/reset', async () => {
    let resolveFirst!: (db: AnexoDb) => void;
    mockDispatch
      .mockReturnValueOnce(
        new Promise<AnexoDb>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(createDefaultDb(2000));

    const cmd1: DbCommand = { kind: 'folder/create', folder: makeFolder('f1', 'BeforeReset') };
    const p1 = dispatchAndCommit(cmd1);
    const pReset = dispatchAndCommit({ kind: 'db/reset' });

    resolveFirst(applyCommand(createDefaultDb(1000), cmd1));
    await p1;
    await pReset;

    expect(useDbStore.getState().db.folders.f1).toBeUndefined();
    expect(useDbStore.getState().db.revision).toBe(0);
  });

  it('commits optimistic commands queued while db/reset is in flight', async () => {
    let resolveReset!: (db: AnexoDb) => void;
    const resetDb = createDefaultDb(2000);
    const afterCmd: DbCommand = { kind: 'folder/create', folder: makeFolder('f-after', 'After') };
    const afterAuthoritative = applyCommand(resetDb, afterCmd);

    mockDispatch
      .mockReturnValueOnce(
        new Promise<AnexoDb>((resolve) => {
          resolveReset = resolve;
        }),
      )
      .mockResolvedValueOnce(afterAuthoritative);

    const pReset = dispatchAndCommit({ kind: 'db/reset' });
    const pAfter = dispatchAndCommit(afterCmd);

    resolveReset(resetDb);
    await pReset;
    await pAfter;

    expect(useDbStore.getState().db.folders['f-after']?.name).toBe('After');
    expect(useDbStore.getState().db.revision).toBe(afterAuthoritative.revision);
  });
});
