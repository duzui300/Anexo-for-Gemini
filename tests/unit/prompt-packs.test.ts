import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/data/commands';
import { createDefaultDb } from '../../src/data/defaults';
import {
  BUILTIN_PROMPT_PACKS,
  buildInstallPackBatch,
  buildRemovePackBatch,
  packSource,
  parsePackIdFromSource,
  parsePromptImport,
} from '../../src/domain/prompt-packs';

describe('parsePromptImport', () => {
  it('accepts a flat prompt array', () => {
    const parsed = parsePromptImport(
      JSON.stringify([
        { label: 'Review', content: 'Review {{code}}' },
        { label: '  ', content: 'ignored' },
      ]),
    );
    expect(parsed).toEqual({
      kind: 'prompts',
      prompts: [{ label: 'Review', content: 'Review {{code}}' }],
    });
  });

  it('accepts the existing { version: 1, prompts: [...] } export format', () => {
    const parsed = parsePromptImport(
      JSON.stringify({
        version: 1,
        exportedAt: '2026-01-01T00:00:00.000Z',
        prompts: [{ label: 'Summarize', content: 'Summarize {{topic}}' }],
      }),
    );
    expect(parsed).toEqual({
      kind: 'prompts',
      prompts: [{ label: 'Summarize', content: 'Summarize {{topic}}' }],
    });
  });

  it('accepts a versioned prompt pack manifest', () => {
    const parsed = parsePromptImport(
      JSON.stringify({
        id: 'pack-review',
        name: 'Review Pack',
        slug: 'review-pack',
        version: '1.2.0',
        prompts: [
          { label: 'PR Review', content: 'Review {{diff}}' },
          { label: 'Test Plan', content: 'Write tests for {{feature}}' },
        ],
      }),
    );
    expect(parsed.kind).toBe('pack');
    if (parsed.kind === 'pack') {
      expect(parsed.pack.id).toBe('pack-review');
      expect(parsed.pack.version).toBe('1.2.0');
      expect(parsed.pack.prompts).toHaveLength(2);
    }
  });

  it('rejects reserved pack IDs and empty prompt lists', () => {
    expect(() =>
      parsePromptImport(
        JSON.stringify({
          id: '__proto__',
          name: 'Bad',
          slug: 'bad',
          version: '1.0.0',
          prompts: [{ label: 'A', content: 'B' }],
        }),
      ),
    ).toThrow();

    expect(() =>
      parsePromptImport(
        JSON.stringify({
          id: 'empty-pack',
          name: 'Empty',
          slug: 'empty',
          version: '1.0.0',
          prompts: [],
        }),
      ),
    ).toThrow();
  });
});

describe('pack install, edit detach, remove, and undo', () => {
  it('installs a pack atomically, tags prompts with pack:<id>, and restores on undo', () => {
    const db0 = createDefaultDb(1000);
    const starter = BUILTIN_PROMPT_PACKS[0]!;

    const installCmd = buildInstallPackBatch(starter, db0, 2000);
    const db1 = applyCommand(db0, installCmd);

    expect(db1.installedPacks[starter.id]).toEqual({
      id: starter.id,
      name: starter.name,
      slug: starter.slug,
      version: starter.version,
      installedAt: 2000,
    });

    const installedPrompts = Object.values(db1.prompts);
    expect(installedPrompts).toHaveLength(starter.prompts.length);
    for (const prompt of installedPrompts) {
      expect(prompt.source).toBe(packSource(starter.id));
      expect(parsePackIdFromSource(prompt.source)).toBe(starter.id);
    }

    // Edit one prompt: it must detach to source: "manual".
    const editedPrompt = installedPrompts[0]!;
    const db2 = applyCommand(db1, {
      kind: 'prompt/update',
      id: editedPrompt.id,
      patch: { label: 'My Custom Review', content: 'Custom {{code}}' },
    });
    expect(db2.prompts[editedPrompt.id]?.source).toBe('manual');

    // Remove the pack: only unmodified pack prompts and the pack record are removed.
    const removal = buildRemovePackBatch(starter.id, db2);
    expect(removal).not.toBeNull();
    expect(removal!.removedPrompts).toHaveLength(starter.prompts.length - 1);

    const db3 = applyCommand(db2, removal!.removeCommand);
    expect(db3.installedPacks[starter.id]).toBeUndefined();
    expect(Object.keys(db3.prompts)).toEqual([editedPrompt.id]);
    expect(db3.prompts[editedPrompt.id]?.label).toBe('My Custom Review');

    // Undo restores the pack record and all unmodified prompts without touching the edited one.
    const db4 = applyCommand(db3, removal!.restoreCommand);
    expect(db4.installedPacks[starter.id]).toEqual(db2.installedPacks[starter.id]);
    expect(Object.keys(db4.prompts)).toHaveLength(starter.prompts.length);
    expect(db4.prompts[editedPrompt.id]?.source).toBe('manual');
  });
});
