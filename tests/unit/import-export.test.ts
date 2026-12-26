import { describe, expect, it } from 'vitest';
import { createDefaultDb } from '@/data/defaults';
import { MAX_IMPORT_BYTES, parseDbFile, serializeDb } from '@/data/import-export';
import { DB_LIMITS, DbSchema } from '@/data/schema';

describe('parseDbFile', () => {
  it('round-trips a serialized Anexo backup', () => {
    const db = createDefaultDb();
    expect(parseDbFile(serializeDb(db))).toEqual(db);
  });

  it('accepts a raw database document from an older backup', () => {
    const db = createDefaultDb();
    expect(parseDbFile(JSON.stringify(db))).toEqual(db);
  });

  it('rejects objects that do not identify themselves as Anexo data', () => {
    expect(() => parseDbFile('{}')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('{"foo":1}')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('{"app":"anexo","db":{}}')).toThrow(/not an Anexo backup/);
  });

  it('rejects arrays and primitives', () => {
    expect(() => parseDbFile('[]')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('"anexo"')).toThrow(/not an Anexo backup/);
  });

  it('rejects invalid JSON with a specific message', () => {
    expect(() => parseDbFile('{')).toThrow(/not valid JSON/);
  });

  it('rejects ASCII payloads exceeding MAX_IMPORT_BYTES before JSON.parse', () => {
    const oversized = '{'.repeat(MAX_IMPORT_BYTES + 1);
    expect(() => parseDbFile(oversized)).toThrow(/import limit/i);
  });

  it('rejects multi-byte UTF-8 payloads exceeding MAX_IMPORT_BYTES even when string length is smaller', () => {
    // Each 'é' is 1 UTF-16 code unit but 2 UTF-8 bytes.
    const multiByteOversized = 'é'.repeat(Math.floor(MAX_IMPORT_BYTES / 2) + 1);
    expect(multiByteOversized.length).toBeLessThan(MAX_IMPORT_BYTES);
    expect(() => parseDbFile(multiByteOversized)).toThrow(/import limit/i);
  });
});

describe('DbSchema collection entry limits', () => {
  it('rejects oversized folders, conversationFolders, bookmarks, notes, prompts, installedPacks, and collapsedFolderIds', () => {
    const base = createDefaultDb(1000);

    const tooManyFolders: Record<string, unknown> = {};
    for (let i = 0; i <= DB_LIMITS.folders; i += 1) {
      tooManyFolders[`f${i}`] = {
        id: `f${i}`,
        name: `Folder ${i}`,
        color: null,
        parentId: null,
        order: i,
        createdAt: 1,
        updatedAt: 1,
      };
    }
    expect(() => DbSchema.parse({ ...base, folders: tooManyFolders })).toThrow(/Too many entries/);

    const tooManyConvFolders: Record<string, string> = {};
    for (let i = 0; i <= DB_LIMITS.conversationFolders; i += 1) {
      tooManyConvFolders[`c${i}`] = 'f1';
    }
    expect(() => DbSchema.parse({ ...base, conversationFolders: tooManyConvFolders })).toThrow(
      /Too many entries/,
    );

    const tooManyBookmarks: Record<string, unknown> = {};
    for (let i = 0; i <= DB_LIMITS.bookmarks; i += 1) {
      tooManyBookmarks[`b${i}`] = {
        id: `b${i}`,
        conversationId: 'c1',
        messageId: null,
        messageIndex: 0,
        role: 'user',
        preview: 'hi',
        conversationTitle: null,
        createdAt: 1,
      };
    }
    expect(() => DbSchema.parse({ ...base, bookmarks: tooManyBookmarks })).toThrow(
      /Too many entries/,
    );

    const tooManyNotes: Record<string, unknown> = {};
    for (let i = 0; i <= DB_LIMITS.notes; i += 1) {
      tooManyNotes[`n${i}`] = {
        id: `n${i}`,
        conversationId: 'c1',
        messageId: null,
        messageIndex: 0,
        role: 'assistant',
        anchorText: null,
        text: 'note',
        conversationTitle: null,
        createdAt: 1,
        updatedAt: 1,
        orphaned: false,
      };
    }
    expect(() => DbSchema.parse({ ...base, notes: tooManyNotes })).toThrow(/Too many entries/);

    const tooManyPrompts: Record<string, unknown> = {};
    for (let i = 0; i <= DB_LIMITS.prompts; i += 1) {
      tooManyPrompts[`p${i}`] = {
        id: `p${i}`,
        label: 'Prompt',
        content: 'Body',
        source: 'manual',
        sourceMessageId: null,
        createdAt: 1,
        updatedAt: 1,
      };
    }
    expect(() => DbSchema.parse({ ...base, prompts: tooManyPrompts })).toThrow(/Too many entries/);

    const tooManyPacks: Record<string, unknown> = {};
    for (let i = 0; i <= DB_LIMITS.installedPacks; i += 1) {
      tooManyPacks[`pk${i}`] = {
        id: `pk${i}`,
        name: 'Pack',
        slug: 'pack',
        version: '1.0.0',
        installedAt: 1,
      };
    }
    expect(() => DbSchema.parse({ ...base, installedPacks: tooManyPacks })).toThrow(
      /Too many entries/,
    );

    const tooManyCollapsed = Array.from(
      { length: DB_LIMITS.collapsedFolderIds + 1 },
      (_, i) => `f${i}`,
    );
    expect(() =>
      DbSchema.parse({
        ...base,
        settings: {
          ...base.settings,
          ui: { ...base.settings.ui, collapsedFolderIds: tooManyCollapsed },
        },
      }),
    ).toThrow();
  });
});
