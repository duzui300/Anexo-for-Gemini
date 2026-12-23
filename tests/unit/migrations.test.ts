import { describe, expect, it } from 'vitest';
import { createDefaultDb, DEFAULT_SETTINGS } from '../../src/data/defaults';
import { DbTooNewError, normalizeDb, repairIntegrity } from '../../src/data/migrations';
import { DbSchema } from '../../src/data/schema';

describe('normalizeDb', () => {
  it('returns null when nothing is stored', () => {
    expect(normalizeDb(undefined)).toBeNull();
    expect(normalizeDb(null)).toBeNull();
  });

  it('migrates a partial v1 document and fills defaults', () => {
    const db = normalizeDb({
      schemaVersion: 1,
      revision: 4,
      folders: {},
      settings: { features: { sidebar: false } },
    });

    expect(db).not.toBeNull();
    expect(db?.revision).toBe(4);
    expect(db?.settings.features.sidebar).toBe(false);
    expect(db?.settings.features.timestamps).toBe(DEFAULT_SETTINGS.features.timestamps);
    expect(db?.settings.ui.railWidth).toBe(DEFAULT_SETTINGS.ui.railWidth);
    expect(db?.flags.welcomeSeen).toBe(false);
  });

  it('round-trips a default document', () => {
    const original = createDefaultDb(1234);
    const parsed = normalizeDb(original);
    expect(parsed).toEqual(original);
  });

  it('rejects documents from a newer schema', () => {
    expect(() => normalizeDb({ schemaVersion: 99 })).toThrow(DbTooNewError);
  });

  it('rejects non-object payloads', () => {
    expect(() => normalizeDb('nope')).toThrow(/not an object/);
  });

  it('rejects invalid folder data', () => {
    expect(() =>
      normalizeDb({
        schemaVersion: 1,
        folders: {
          x: {
            id: 'x',
            name: '',
            color: null,
            parentId: null,
            order: 0,
            createdAt: 1,
            updatedAt: 1,
          },
        },
      }),
    ).toThrow();
  });

  it('repairs dangling parents, cycles, dangling conversationFolders, and stale collapsedFolderIds', () => {
    const db = normalizeDb({
      schemaVersion: 1,
      revision: 3,
      folders: {
        a: { id: 'a', name: 'A', color: null, parentId: 'b', order: 0, createdAt: 1, updatedAt: 1 },
        b: { id: 'b', name: 'B', color: null, parentId: 'a', order: 1, createdAt: 1, updatedAt: 1 },
        c: {
          id: 'c',
          name: 'C',
          color: null,
          parentId: 'missing',
          order: 2,
          createdAt: 1,
          updatedAt: 1,
        },
      },
      conversationFolders: {
        conv1: 'a',
        conv2: 'missing',
      },
      settings: {
        ui: { collapsedFolderIds: ['a', 'missing'] },
      },
    });

    expect(db).not.toBeNull();
    expect(db?.folders.c?.parentId).toBeNull();
    expect(db?.folders.a?.parentId === null || db?.folders.b?.parentId === null).toBe(true);
    expect(db?.conversationFolders).toEqual({ conv1: 'a' });
    expect(db?.settings.ui.collapsedFolderIds).toEqual(['a']);
  });
});

function withOwnKey<T>(key: string, value: T): Record<string, T> {
  const record: Record<string, T> = {};
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return record;
}

describe('DbSchema record key and collapsedFolderIds validation', () => {
  const invalidKeys = ['__proto__', 'constructor', 'prototype', '', 'x'.repeat(129)];

  const sampleFolder = {
    id: 'f1',
    name: 'Folder',
    color: null,
    parentId: null,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  const sampleBookmark = {
    id: 'b1',
    conversationId: 'c1',
    messageId: null,
    messageIndex: 0,
    role: 'user' as const,
    preview: 'hi',
    conversationTitle: null,
    createdAt: 1,
  };
  const sampleNote = {
    id: 'n1',
    conversationId: 'c1',
    messageId: null,
    messageIndex: 0,
    role: 'assistant' as const,
    anchorText: null,
    text: 'note',
    conversationTitle: null,
    createdAt: 1,
    updatedAt: 1,
    orphaned: false,
  };
  const samplePrompt = {
    id: 'p1',
    label: 'Prompt',
    content: 'Body',
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 1,
  };
  const samplePack = {
    id: 'pk1',
    name: 'Pack',
    slug: 'pack',
    version: '1.0.0',
    installedAt: 1,
  };

  for (const badKey of invalidKeys) {
    it(`rejects invalid record key ${JSON.stringify(badKey)} across all DbSchema maps`, () => {
      const base = createDefaultDb(1000);

      expect(() =>
        DbSchema.parse({ ...base, folders: withOwnKey(badKey, sampleFolder) }),
      ).toThrow();
      expect(() =>
        DbSchema.parse({ ...base, conversationFolders: withOwnKey(badKey, 'f1') }),
      ).toThrow();
      expect(() =>
        DbSchema.parse({ ...base, bookmarks: withOwnKey(badKey, sampleBookmark) }),
      ).toThrow();
      expect(() => DbSchema.parse({ ...base, notes: withOwnKey(badKey, sampleNote) })).toThrow();
      expect(() =>
        DbSchema.parse({ ...base, prompts: withOwnKey(badKey, samplePrompt) }),
      ).toThrow();
      expect(() =>
        DbSchema.parse({ ...base, installedPacks: withOwnKey(badKey, samplePack) }),
      ).toThrow();
    });

    it(`rejects invalid collapsedFolderIds entry ${JSON.stringify(badKey)}`, () => {
      const base = createDefaultDb(1000);
      expect(() =>
        DbSchema.parse({
          ...base,
          settings: {
            ...base.settings,
            ui: { ...base.settings.ui, collapsedFolderIds: [badKey] },
          },
        }),
      ).toThrow();
    });
  }
});

describe('repairIntegrity', () => {
  it('rekeys mismatched folder keys, breaks cycles, and removes dangling references', () => {
    const db = createDefaultDb(1000);
    db.folders = {
      wrongKey: {
        id: 'a',
        name: 'A',
        color: null,
        parentId: 'b',
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      b: {
        id: 'b',
        name: 'B',
        color: null,
        parentId: 'a',
        order: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    };
    db.conversationFolders = { c1: 'a', c2: 'missing' };
    db.settings.ui.collapsedFolderIds = ['a', 'wrongKey'];

    const repaired = repairIntegrity(db);
    expect(Object.keys(repaired.folders).sort()).toEqual(['a', 'b']);
    expect(repaired.folders.a?.parentId === null || repaired.folders.b?.parentId === null).toBe(
      true,
    );
    expect(repaired.conversationFolders).toEqual({ c1: 'a' });
    expect(repaired.settings.ui.collapsedFolderIds).toEqual(['a']);
  });
});
