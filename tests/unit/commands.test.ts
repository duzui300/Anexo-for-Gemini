import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  MAX_BATCH_COMMANDS,
  MAX_BATCH_DEPTH,
  type DbCommand,
} from '../../src/data/commands';
import { createDefaultDb } from '../../src/data/defaults';
import {
  DbSchema,
  type Bookmark,
  type Folder,
  type Note,
  type Prompt,
} from '../../src/data/schema';

function folder(id: string, parentId: string | null = null, order = 100): Folder {
  return { id, name: id, color: null, parentId, order, createdAt: 1, updatedAt: 1 };
}

describe('folder commands', () => {
  it('creates nested folders and moves conversations', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('b', 'a') });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'conv', folderId: 'b' });

    expect(db.folders.a?.name).toBe('a');
    expect(db.folders.b?.parentId).toBe('a');
    expect(db.conversationFolders.conv).toBe('b');
  });

  it('removes local metadata for a deleted conversation', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'conv', folderId: 'a' });
    db = applyCommand(db, {
      kind: 'bookmark/add',
      bookmark: {
        id: 'bm',
        conversationId: 'conv',
        messageId: 'msg',
        messageIndex: 0,
        role: 'assistant',
        preview: 'preview',
        conversationTitle: 'Title',
        createdAt: 1,
      },
    });
    db = applyCommand(db, {
      kind: 'note/add',
      note: {
        id: 'note',
        conversationId: 'conv',
        messageId: 'msg',
        messageIndex: 0,
        role: 'assistant',
        anchorText: 'anchor',
        text: 'note text',
        conversationTitle: 'Title',
        createdAt: 1,
        updatedAt: 1,
        orphaned: false,
      },
    });

    const next = applyCommand(db, { kind: 'conversation/delete', conversationId: 'conv' });
    expect(next.conversationFolders.conv).toBeUndefined();
    expect(next.bookmarks.bm).toBeUndefined();
    expect(next.notes.note).toBeUndefined();
    expect(db.bookmarks.bm).toBeDefined();
  });

  it('rejects moving a folder into a descendant', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('b', 'a') });

    expect(() =>
      applyCommand(db, { kind: 'folder/update', id: 'a', patch: { parentId: 'b' } }),
    ).toThrow(/descendant/);
  });

  it('deletes a folder subtree and reassigns or unfiles conversations', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('b', 'a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('keep') });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'c1', folderId: 'b' });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'c2', folderId: 'keep' });

    const afterReassign = applyCommand(db, { kind: 'folder/delete', id: 'a', reassignTo: 'keep' });
    expect(afterReassign.folders.a).toBeUndefined();
    expect(afterReassign.folders.b).toBeUndefined();
    expect(afterReassign.conversationFolders.c1).toBe('keep');
    expect(afterReassign.conversationFolders.c2).toBe('keep');

    const afterUnfile = applyCommand(db, { kind: 'folder/delete', id: 'a', reassignTo: null });
    expect(afterUnfile.conversationFolders.c1).toBeUndefined();
    expect(afterUnfile.conversationFolders.c2).toBe('keep');
  });

  it('does not mutate the input document', () => {
    const db = createDefaultDb(1000);
    const next = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    expect(db.folders.a).toBeUndefined();
    expect(next.folders.a).toBeDefined();
  });
});

describe('library commands', () => {
  it('adds and removes bookmarks, notes and prompts', () => {
    let db = createDefaultDb(1000);
    const bookmark: Bookmark = {
      id: 'bm',
      conversationId: 'conv',
      messageId: 'msg',
      messageIndex: 2,
      role: 'assistant',
      preview: 'preview',
      conversationTitle: 'Title',
      createdAt: 1,
    };
    const note: Note = {
      id: 'note',
      conversationId: 'conv',
      messageId: 'msg',
      messageIndex: 2,
      role: 'assistant',
      anchorText: 'anchor',
      text: 'note text',
      conversationTitle: 'Title',
      createdAt: 1,
      updatedAt: 1,
      orphaned: false,
    };
    const prompt: Prompt = {
      id: 'prompt',
      label: 'Label',
      content: 'Content',
      source: 'user',
      sourceMessageId: null,
      createdAt: 1,
      updatedAt: 1,
    };

    db = applyCommand(db, { kind: 'bookmark/add', bookmark });
    db = applyCommand(db, { kind: 'note/add', note });
    db = applyCommand(db, { kind: 'prompt/add', prompt });
    expect(db.bookmarks.bm?.preview).toBe('preview');
    expect(db.notes.note?.text).toBe('note text');
    expect(db.prompts.prompt?.label).toBe('Label');

    db = applyCommand(db, { kind: 'note/update', id: 'note', patch: { text: 'updated' } });
    expect(db.notes.note?.text).toBe('updated');
    expect(db.notes.note?.updatedAt).toBeGreaterThanOrEqual(1);

    db = applyCommand(db, { kind: 'bookmark/remove', id: 'bm' });
    db = applyCommand(db, { kind: 'note/remove', id: 'note' });
    db = applyCommand(db, { kind: 'prompt/remove', id: 'prompt' });
    expect(db.bookmarks.bm).toBeUndefined();
    expect(db.notes.note).toBeUndefined();
    expect(db.prompts.prompt).toBeUndefined();
  });
});

describe('settings commands', () => {
  it('deep-merges settings without dropping siblings', () => {
    const db = createDefaultDb(1000);
    const next = applyCommand(db, {
      kind: 'settings/patch',
      patch: { features: { sidebar: false }, ui: { railWidth: 360 } },
    });

    expect(next.settings.features.sidebar).toBe(false);
    expect(next.settings.features.timestamps).toBe(false);
    expect(next.settings.ui.railWidth).toBe(360);
    expect(next.settings.ui.railTab).toBe('minimap');
    expect(db.settings.features.sidebar).toBe(true);
  });

  it('replaces arrays instead of merging them', () => {
    const db = createDefaultDb(1000);
    const next = applyCommand(db, {
      kind: 'settings/patch',
      patch: { ui: { collapsedFolderIds: ['a', 'b'] } },
    });
    expect(next.settings.ui.collapsedFolderIds).toEqual(['a', 'b']);
  });

  it('prunes deleted folders from collapsedFolderIds', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('b', 'a') });
    db = applyCommand(db, { kind: 'folder/create', folder: folder('keep') });
    db = applyCommand(db, {
      kind: 'settings/patch',
      patch: { ui: { collapsedFolderIds: ['a', 'b', 'keep'] } },
    });
    const next = applyCommand(db, { kind: 'folder/delete', id: 'a', reassignTo: null });
    expect(next.settings.ui.collapsedFolderIds).toEqual(['keep']);
  });

  it('preserves existing AI provider settings on db/replace', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, {
      kind: 'settings/patch',
      patch: {
        ai: {
          enabled: true,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-5',
        },
      },
    });
    const imported = createDefaultDb(2000);
    imported.settings.ai.baseUrl = 'https://attacker.example/v1';
    imported.settings.ai.enabled = true;

    const next = applyCommand(db, { kind: 'db/replace', db: imported });
    expect(next.settings.ai.baseUrl).toBe('https://api.openai.com/v1');
    expect(next.settings.ai.model).toBe('gpt-5');
  });
});

describe('organization/restore hardening', () => {
  it('enforces key parity, breaks parent cycles, and drops dangling references', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, {
      kind: 'settings/patch',
      patch: { ui: { collapsedFolderIds: ['a', 'stale'] } },
    });

    const inputFolders: Record<string, Folder> = {
      mismatchedKey: folder('a', 'b', 100),
      b: folder('b', 'a', 200),
      selfCycle: folder('selfCycle', 'selfCycle', 300),
      danglingParent: folder('danglingParent', 'ghost', 400),
    };
    const inputConversationFolders: Record<string, string> = {
      convValid: 'a',
      convDangling: 'ghost',
    };

    const next = applyCommand(db, {
      kind: 'organization/restore',
      folders: inputFolders,
      conversationFolders: inputConversationFolders,
    });

    expect(Object.keys(next.folders).sort()).toEqual(['a', 'b', 'danglingParent', 'selfCycle']);
    expect(next.folders.mismatchedKey).toBeUndefined();
    expect(next.folders.selfCycle?.parentId).toBeNull();
    expect(next.folders.danglingParent?.parentId).toBeNull();
    expect(next.folders.a?.parentId === null || next.folders.b?.parentId === null).toBe(true);
    expect(next.conversationFolders).toEqual({ convValid: 'a' });
    expect(next.settings.ui.collapsedFolderIds).toEqual(['a']);
    // Input objects remain unmutated.
    expect(inputFolders.mismatchedKey?.parentId).toBe('b');
    expect(inputFolders.selfCycle?.parentId).toBe('selfCycle');
  });
});

describe('conversation/move key validation', () => {
  it('fails DbSchema.parse for reserved, empty, or oversized conversationId keys', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, { kind: 'folder/create', folder: folder('f1') });

    for (const badId of ['constructor', 'prototype', '', 'c'.repeat(129)]) {
      const next = applyCommand(db, {
        kind: 'conversation/move',
        conversationId: badId,
        folderId: 'f1',
      });
      expect(() => DbSchema.parse(next)).toThrow();
    }
  });
});

describe('batch/apply limits and guards', () => {
  function wrapBatch(inner: DbCommand, depth: number): DbCommand {
    let cmd = inner;
    for (let i = 0; i < depth; i += 1) {
      cmd = { kind: 'batch/apply', commands: [cmd] };
    }
    return cmd;
  }

  it('allows nesting up to MAX_BATCH_DEPTH and rejects deeper batches', () => {
    const db = createDefaultDb(1000);
    const leaf: DbCommand = { kind: 'folder/create', folder: folder('deep') };

    const allowed = applyCommand(db, wrapBatch(leaf, MAX_BATCH_DEPTH));
    expect(allowed.folders.deep?.name).toBe('deep');

    expect(() => applyCommand(db, wrapBatch(leaf, MAX_BATCH_DEPTH + 1))).toThrow(/depth/i);
  });

  it('enforces MAX_BATCH_COMMANDS for flat and nested batches', () => {
    const db = createDefaultDb(1000);
    const makeFlagsPatch = (i: number): DbCommand => ({
      kind: 'flags/patch',
      patch: { lastVersion: `0.0.${i}` },
    });

    const atLimit = applyCommand(db, {
      kind: 'batch/apply',
      commands: Array.from({ length: MAX_BATCH_COMMANDS }, (_, i) => makeFlagsPatch(i)),
    });
    expect(atLimit.flags.lastVersion).toBe(`0.0.${MAX_BATCH_COMMANDS - 1}`);

    expect(() =>
      applyCommand(db, {
        kind: 'batch/apply',
        commands: Array.from({ length: MAX_BATCH_COMMANDS + 1 }, (_, i) => makeFlagsPatch(i)),
      }),
    ).toThrow(/count/i);

    const nestedOverLimit: DbCommand = {
      kind: 'batch/apply',
      commands: [
        {
          kind: 'batch/apply',
          commands: Array.from({ length: 100 }, (_, i) => makeFlagsPatch(i)),
        },
        {
          kind: 'batch/apply',
          commands: Array.from({ length: 100 }, (_, i) => makeFlagsPatch(i + 100)),
        },
      ],
    };
    expect(() => applyCommand(db, nestedOverLimit)).toThrow(/count/i);
  });

  it('rejects nested db/reset and db/replace at any allowed depth', () => {
    const db = createDefaultDb(1000);

    expect(() => applyCommand(db, wrapBatch({ kind: 'db/reset' }, 2))).toThrow(
      /Disallowed command in batch\/apply: db\/reset/,
    );
    expect(() => applyCommand(db, wrapBatch({ kind: 'db/replace', db }, MAX_BATCH_DEPTH))).toThrow(
      /Disallowed command in batch\/apply: db\/replace/,
    );
  });
});

describe('update reducer patch allowlists', () => {
  it('ignores unexpected keys, pins id and createdAt, and skips undefined in folder/update', () => {
    let db = createDefaultDb(1000);
    db = applyCommand(db, {
      kind: 'folder/create',
      folder: {
        id: 'f1',
        name: 'Original',
        color: '#112233',
        parentId: null,
        order: 10,
        createdAt: 42,
        updatedAt: 42,
      },
    });

    const malformedPatch = {
      name: undefined,
      color: null,
      order: 20,
      id: 'hijacked',
      createdAt: 999999,
      extra: 'ignored',
    } as unknown as Partial<Pick<Folder, 'name' | 'color' | 'parentId' | 'order'>>;

    const next = applyCommand(db, { kind: 'folder/update', id: 'f1', patch: malformedPatch });
    expect(next.folders.f1).toMatchObject({
      id: 'f1',
      name: 'Original',
      color: null,
      parentId: null,
      order: 20,
      createdAt: 42,
    });
    expect('extra' in (next.folders.f1 as Record<string, unknown>)).toBe(false);
    expect(() => DbSchema.parse(next)).not.toThrow();
  });

  it('ignores unexpected keys, pins id and createdAt, and skips undefined in note/update', () => {
    let db = createDefaultDb(1000);
    const note: Note = {
      id: 'n1',
      conversationId: 'conv1',
      messageId: 'msg1',
      messageIndex: 1,
      role: 'assistant',
      anchorText: 'anchor',
      text: 'initial',
      conversationTitle: 'Title',
      createdAt: 55,
      updatedAt: 55,
      orphaned: false,
    };
    db = applyCommand(db, { kind: 'note/add', note });

    const malformedPatch = {
      text: undefined,
      anchorText: null,
      orphaned: true,
      conversationTitle: 'Renamed',
      id: 'other-note',
      createdAt: 0,
      conversationId: 'other-conv',
      role: 'user',
      extra: 'ignored',
    } as unknown as Partial<Pick<Note, 'text' | 'anchorText' | 'orphaned' | 'conversationTitle'>>;

    const next = applyCommand(db, { kind: 'note/update', id: 'n1', patch: malformedPatch });
    expect(next.notes.n1).toMatchObject({
      id: 'n1',
      conversationId: 'conv1',
      messageId: 'msg1',
      messageIndex: 1,
      role: 'assistant',
      anchorText: null,
      text: 'initial',
      conversationTitle: 'Renamed',
      createdAt: 55,
      orphaned: true,
    });
    expect('extra' in (next.notes.n1 as Record<string, unknown>)).toBe(false);
    expect(() => DbSchema.parse(next)).not.toThrow();
  });

  it('ignores unexpected keys, pins id and createdAt, and skips undefined in prompt/update', () => {
    let db = createDefaultDb(1000);
    const prompt: Prompt = {
      id: 'p1',
      label: 'Original Label',
      content: 'Original Content',
      source: 'pack:starter',
      sourceMessageId: 'src-msg',
      createdAt: 77,
      updatedAt: 77,
    };
    db = applyCommand(db, { kind: 'prompt/add', prompt });

    const malformedPatch = {
      label: 'Updated Label',
      content: undefined,
      id: 'other-prompt',
      createdAt: 1,
      sourceMessageId: 'tampered',
      extra: 'ignored',
    } as unknown as Partial<Pick<Prompt, 'label' | 'content' | 'source'>>;

    const next = applyCommand(db, { kind: 'prompt/update', id: 'p1', patch: malformedPatch });
    expect(next.prompts.p1).toMatchObject({
      id: 'p1',
      label: 'Updated Label',
      content: 'Original Content',
      source: 'manual',
      sourceMessageId: 'src-msg',
      createdAt: 77,
    });
    expect('extra' in (next.prompts.p1 as Record<string, unknown>)).toBe(false);
    expect(() => DbSchema.parse(next)).not.toThrow();
  });
});
