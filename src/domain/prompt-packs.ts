import type { DbCommand } from '@/data/commands';
import { InstalledPackSchema, type AnexoDb, type InstalledPack, type Prompt } from '@/data/schema';
import { newId } from './id';

export interface PromptPackPrompt {
  label: string;
  content: string;
}

export interface PromptPackManifest {
  id: string;
  name: string;
  slug: string;
  version: string;
  description?: string;
  prompts: PromptPackPrompt[];
}

export type PromptImportResult =
  { kind: 'pack'; pack: PromptPackManifest } | { kind: 'prompts'; prompts: PromptPackPrompt[] };

export const PACK_SOURCE_PREFIX = 'pack:';

export function packSource(packId: string): string {
  return `${PACK_SOURCE_PREFIX}${packId}`;
}

export function parsePackIdFromSource(source: string): string | null {
  if (!source.startsWith(PACK_SOURCE_PREFIX)) return null;
  const id = source.slice(PACK_SOURCE_PREFIX.length).trim();
  return id.length > 0 ? id : null;
}

/**
 * Local-only starter prompt packs. Never fetched remotely.
 */
export const BUILTIN_PROMPT_PACKS: readonly PromptPackManifest[] = [
  {
    id: 'starter-engineering',
    name: 'Engineering & Code Review',
    slug: 'starter-engineering',
    version: '1.0.0',
    description: 'Code review, debugging, and architecture prompts with fillable variables.',
    prompts: [
      {
        label: 'Code review',
        content:
          'Review the following {{language:TypeScript}} code for correctness, edge cases, and maintainability. Keep feedback {{tone:concise}} and prioritize high-impact issues.\n\n```{{language:TypeScript}}\n{{code}}\n```',
      },
      {
        label: 'Debug root cause',
        content:
          'Help me find the root cause of this {{language:TypeScript}} error:\n\nError: {{error}}\n\nContext: {{context}}\n\nList the most likely causes ranked by probability and the fastest way to verify each.',
      },
      {
        label: 'Refactor plan',
        content:
          'Propose a step-by-step refactoring plan for {{component}} with the goal of {{goal:improving readability and testability}}. Preserve existing public behavior.',
      },
    ],
  },
  {
    id: 'starter-writing',
    name: 'Writing & Synthesis',
    slug: 'starter-writing',
    version: '1.0.0',
    description: 'Reusable templates for summarizing, rewriting, and drafting updates.',
    prompts: [
      {
        label: 'Rewrite with tone',
        content:
          'Rewrite the text below for {{audience:a technical team}} in a {{tone:clear and concise}} tone without losing key facts:\n\n{{text}}',
      },
      {
        label: 'Executive summary',
        content:
          'Summarize {{topic}} in {{length:5 bullet points}} focusing on decisions, risks, and next steps.',
      },
    ],
  },
];

function sanitizePrompts(rawList: unknown[]): PromptPackPrompt[] {
  const result: PromptPackPrompt[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { label?: unknown; content?: unknown };
    const label = typeof record.label === 'string' ? record.label.trim().slice(0, 128) : '';
    const content =
      typeof record.content === 'string' ? record.content.trim().slice(0, 20_000) : '';
    if (!label || !content) continue;
    result.push({ label, content });
  }
  return result;
}

function isPackManifestCandidate(value: Record<string, unknown>): boolean {
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.slug === 'string' &&
    typeof value.version === 'string' &&
    Array.isArray(value.prompts)
  );
}

/**
 * Parses either a flat prompt array (`[{ label, content }]` or `{ prompts: [...] }`)
 * or a versioned pack manifest (`{ id, name, slug, version, prompts }`).
 */
export function parsePromptImport(text: string): PromptImportResult {
  const parsed = JSON.parse(text) as unknown;

  if (Array.isArray(parsed)) {
    const prompts = sanitizePrompts(parsed);
    if (prompts.length === 0) throw new Error('No valid prompts found.');
    return { kind: 'prompts', prompts };
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid JSON import format.');
  }

  const record = parsed as Record<string, unknown>;
  if (isPackManifestCandidate(record)) {
    const prompts = sanitizePrompts(record.prompts as unknown[]);
    if (prompts.length === 0) {
      throw new Error('Prompt pack must contain at least one valid prompt.');
    }

    const packCheck = InstalledPackSchema.safeParse({
      id: (record.id as string).trim(),
      name: (record.name as string).trim(),
      slug: (record.slug as string).trim(),
      version: (record.version as string).trim(),
      installedAt: 0,
    });
    if (!packCheck.success) {
      throw new Error('Invalid prompt pack metadata.');
    }

    const description =
      typeof record.description === 'string' ? record.description.trim().slice(0, 300) : undefined;

    return {
      kind: 'pack',
      pack: {
        id: packCheck.data.id,
        name: packCheck.data.name,
        slug: packCheck.data.slug,
        version: packCheck.data.version,
        description,
        prompts,
      },
    };
  }

  if (Array.isArray(record.prompts)) {
    const prompts = sanitizePrompts(record.prompts);
    if (prompts.length === 0) throw new Error('No valid prompts found.');
    return { kind: 'prompts', prompts };
  }

  throw new Error('Unrecognized prompt import format.');
}

/**
 * Builds an atomic `batch/apply` command that installs or updates a pack and
 * replaces its unmodified prompts while preserving user-edited detached prompts.
 */
export function buildInstallPackBatch(
  manifest: PromptPackManifest,
  db: AnexoDb,
  now = Date.now(),
): DbCommand {
  const source = packSource(manifest.id);
  const commands: DbCommand[] = [];

  for (const existing of Object.values(db.prompts)) {
    if (existing.source === source) {
      commands.push({ kind: 'prompt/remove', id: existing.id });
    }
  }

  const pack: InstalledPack = {
    id: manifest.id,
    name: manifest.name,
    slug: manifest.slug,
    version: manifest.version,
    installedAt: now,
  };
  commands.push({ kind: 'pack/install', pack });

  for (let i = 0; i < manifest.prompts.length; i += 1) {
    const entry = manifest.prompts[i]!;
    commands.push({
      kind: 'prompt/add',
      prompt: {
        id: newId('prompt'),
        label: entry.label.slice(0, 128),
        content: entry.content.slice(0, 20_000),
        source,
        sourceMessageId: null,
        createdAt: now + i,
        updatedAt: now + i,
      },
    });
  }

  return { kind: 'batch/apply', commands };
}

export interface RemovePackBatch {
  pack: InstalledPack;
  removedPrompts: Prompt[];
  removeCommand: DbCommand;
  restoreCommand: DbCommand;
}

/**
 * Builds atomic `batch/apply` commands to remove an installed pack together
 * with its unmodified linked prompts, plus a symmetric undo command.
 * User-edited prompts have `source: "manual"` and are never removed.
 */
export function buildRemovePackBatch(packId: string, db: AnexoDb): RemovePackBatch | null {
  const pack = Object.hasOwn(db.installedPacks, packId) ? db.installedPacks[packId] : undefined;
  if (!pack) return null;

  const source = packSource(packId);
  const removedPrompts = Object.values(db.prompts).filter((prompt) => prompt.source === source);

  const removeCommand: DbCommand = {
    kind: 'batch/apply',
    commands: [
      { kind: 'pack/remove', id: packId },
      ...removedPrompts.map<DbCommand>((prompt) => ({ kind: 'prompt/remove', id: prompt.id })),
    ],
  };

  const restoreCommand: DbCommand = {
    kind: 'batch/apply',
    commands: [
      { kind: 'pack/install', pack },
      ...removedPrompts.map<DbCommand>((prompt) => ({ kind: 'prompt/add', prompt })),
    ],
  };

  return { pack, removedPrompts, removeCommand, restoreCommand };
}
