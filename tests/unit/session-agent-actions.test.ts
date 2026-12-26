import { describe, expect, it } from 'vitest';
import { applyCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import {
  compileSessionAgentActions,
  extractSessionAgentResponse,
  resolvePaletteColor,
  stripStreamingAgentTags,
} from '@/domain/session-agent-actions';

describe('session-agent-actions', () => {
  it('extracts actions from <agent_actions> and cleans visible prose', () => {
    const raw = [
      'I organized your coding chats into a new folder.',
      '<agent_actions>',
      JSON.stringify([
        {
          type: 'create_folder',
          name: 'Engineering',
          color: 'indigo',
          conversationIds: ['c1', 'c2'],
        },
      ]),
      '</agent_actions>',
    ].join('\n');

    const extracted = extractSessionAgentResponse(raw);
    expect(extracted.cleanAnswer).toBe('I organized your coding chats into a new folder.');
    expect(extracted.truncated).toBe(false);
    expect(extracted.actions).toEqual([
      {
        type: 'create_folder',
        name: 'Engineering',
        color: 'indigo',
        parent: undefined,
        conversationIds: ['c1', 'c2'],
      },
    ]);
  });

  it('salvages complete actions from truncated <agent_actions> blocks', () => {
    const raw =
      'Done!<agent_actions>[{"type":"create_folder","name":"Papers","color":"purple"},{"type":"move_conversations","folder":"Pap';
    const extracted = extractSessionAgentResponse(raw);
    expect(extracted.truncated).toBe(true);
    expect(extracted.cleanAnswer).toBe('Done!');
    expect(extracted.actions).toHaveLength(1);
    expect(extracted.actions[0]).toMatchObject({ type: 'create_folder', name: 'Papers' });
  });

  it('strips in-progress streaming <agent_actions> tags from visible text', () => {
    expect(stripStreamingAgentTags('Organizing now.\n<agent_actions>[{"type":"create')).toBe(
      'Organizing now.',
    );
  });

  it('compiles folder creation, chained moves, color resolution, and skips unknown ids', () => {
    const db = createDefaultDb();
    let seq = 1;
    const plan = compileSessionAgentActions(
      [
        {
          type: 'create_folder',
          name: 'Research',
          color: 'teal',
          conversationIds: ['c1', 'hallucinated-id'],
        },
        {
          type: 'create_folder',
          name: 'Papers',
          parent: 'Research',
          color: 'purple',
        },
        {
          type: 'move_conversations',
          folder: 'Papers',
          conversationIds: ['c2'],
        },
      ],
      db,
      new Set(['c1', 'c2']),
      () => `f-${seq++}`,
      () => 1_700_000_000_000,
    );

    expect(plan.foldersCreated).toBe(2);
    expect(plan.conversationsMoved).toBe(2);
    expect(plan.skippedCount).toBe(1);
    expect(plan.hasDestructiveActions).toBe(false);
    expect(plan.previewItems).toEqual([
      {
        kind: 'create_folder',
        folderName: 'Research',
        parentName: null,
        conversationCount: 1,
      },
      {
        kind: 'create_folder',
        folderName: 'Papers',
        parentName: 'Research',
        conversationCount: 0,
      },
      {
        kind: 'move_conversations',
        folderName: 'Papers',
        conversationCount: 1,
      },
    ]);

    const next = applyCommand(db, { kind: 'batch/apply', commands: plan.commands });
    expect(next.folders['f-1']?.name).toBe('Research');
    expect(next.folders['f-1']?.color).toBe(resolvePaletteColor('teal'));
    expect(next.folders['f-2']?.parentId).toBe('f-1');
    expect(next.conversationFolders.c1).toBe('f-1');
    expect(next.conversationFolders.c2).toBe('f-2');

    // Undo via organization/restore brings back the exact prior folders & assignments.
    const restored = applyCommand(next, {
      kind: 'organization/restore',
      folders: db.folders,
      conversationFolders: db.conversationFolders,
    });
    expect(restored.folders).toEqual({});
    expect(restored.conversationFolders).toEqual({});
  });

  it('rejects folder cycles cleanly without failing the rest of the batch', () => {
    const base = createDefaultDb();
    const withParent = applyCommand(base, {
      kind: 'folder/create',
      folder: {
        id: 'f-parent',
        name: 'Parent',
        color: '#1a73e8',
        parentId: null,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const withChild = applyCommand(withParent, {
      kind: 'folder/create',
      folder: {
        id: 'f-child',
        name: 'Child',
        color: '#1a73e8',
        parentId: 'f-parent',
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });

    const plan = compileSessionAgentActions(
      [
        { type: 'move_folder', folder: 'Parent', parent: 'Child' },
        { type: 'rename_folder', folder: 'Child', name: 'Renamed Child' },
      ],
      withChild,
      new Set(),
    );

    expect(plan.skippedCount).toBe(1);
    expect(plan.foldersUpdated).toBe(1);
    expect(plan.hasDestructiveActions).toBe(false);
    expect(plan.previewItems).toEqual([
      { kind: 'rename_folder', fromName: 'Child', toName: 'Renamed Child' },
    ]);
    const next = applyCommand(withChild, { kind: 'batch/apply', commands: plan.commands });
    expect(next.folders['f-parent']?.parentId).toBeNull();
    expect(next.folders['f-child']?.name).toBe('Renamed Child');
  });

  it('reports accurate cascade deletion counts and affected conversations for delete_folder', () => {
    const base = createDefaultDb();
    let db = applyCommand(base, {
      kind: 'folder/create',
      folder: {
        id: 'f-root',
        name: 'Projects',
        color: '#1a73e8',
        parentId: null,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    db = applyCommand(db, {
      kind: 'folder/create',
      folder: {
        id: 'f-child',
        name: 'Backend',
        color: '#1a73e8',
        parentId: 'f-root',
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    db = applyCommand(db, {
      kind: 'folder/create',
      folder: {
        id: 'f-grandchild',
        name: 'Auth',
        color: '#1a73e8',
        parentId: 'f-child',
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    db = applyCommand(db, {
      kind: 'folder/create',
      folder: {
        id: 'f-archive',
        name: 'Archive',
        color: '#007b83',
        parentId: null,
        order: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    db = applyCommand(db, {
      kind: 'conversation/move',
      conversationId: 'c1',
      folderId: 'f-root',
    });
    db = applyCommand(db, {
      kind: 'conversation/move',
      conversationId: 'c2',
      folderId: 'f-grandchild',
    });
    db = applyCommand(db, {
      kind: 'conversation/move',
      conversationId: 'c3',
      folderId: 'f-archive',
    });

    const unfilePlan = compileSessionAgentActions(
      [{ type: 'delete_folder', folder: 'Projects' }],
      db,
      new Set(['c1', 'c2', 'c3']),
    );
    expect(unfilePlan.foldersDeleted).toBe(3);
    expect(unfilePlan.hasDestructiveActions).toBe(true);
    expect(unfilePlan.previewItems).toEqual([
      {
        kind: 'delete_folder',
        folderName: 'Projects',
        descendantFolderCount: 2,
        totalFoldersDeleted: 3,
        affectedConversationCount: 2,
        reassignToName: null,
      },
    ]);

    const reassignPlan = compileSessionAgentActions(
      [{ type: 'delete_folder', folder: 'Projects', reassignTo: 'Archive' }],
      db,
      new Set(['c1', 'c2', 'c3']),
    );
    expect(reassignPlan.foldersDeleted).toBe(3);
    expect(reassignPlan.hasDestructiveActions).toBe(true);
    expect(reassignPlan.previewItems).toEqual([
      {
        kind: 'delete_folder',
        folderName: 'Projects',
        descendantFolderCount: 2,
        totalFoldersDeleted: 3,
        affectedConversationCount: 2,
        reassignToName: 'Archive',
      },
    ]);

    // Reassigning into a descendant of the deleted folder falls back to null (unfile).
    const invalidReassignPlan = compileSessionAgentActions(
      [{ type: 'delete_folder', folder: 'Projects', reassignTo: 'Backend' }],
      db,
      new Set(['c1', 'c2', 'c3']),
    );
    expect(invalidReassignPlan.previewItems[0]).toMatchObject({
      kind: 'delete_folder',
      reassignToName: null,
      affectedConversationCount: 2,
    });
  });

  it('marks unfile_conversations as destructive with accurate preview count', () => {
    const base = createDefaultDb();
    let db = applyCommand(base, {
      kind: 'folder/create',
      folder: {
        id: 'f1',
        name: 'Work',
        color: '#1a73e8',
        parentId: null,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'c1', folderId: 'f1' });
    db = applyCommand(db, { kind: 'conversation/move', conversationId: 'c2', folderId: 'f1' });

    const plan = compileSessionAgentActions(
      [{ type: 'unfile_conversations', conversationIds: ['c1', 'c2', 'c3'] }],
      db,
      new Set(['c1', 'c2', 'c3']),
    );
    expect(plan.conversationsUnfiled).toBe(2);
    expect(plan.hasDestructiveActions).toBe(true);
    expect(plan.previewItems).toEqual([{ kind: 'unfile_conversations', conversationCount: 2 }]);
  });
});
