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
    const next = applyCommand(withChild, { kind: 'batch/apply', commands: plan.commands });
    expect(next.folders['f-parent']?.parentId).toBeNull();
    expect(next.folders['f-child']?.name).toBe('Renamed Child');
  });
});
