import { cleanup } from '@testing-library/react';
import { createDefaultDb } from '@/data/defaults';
import type { AnexoDb, Folder, Prompt } from '@/data/schema';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';
import type { ConversationSummary } from '@/types/conversation';

export interface SeedDbOptions {
  now?: number;
  hydrated?: boolean;
  error?: string | null;
}

export function seedOverlayDb(
  customize?: (db: AnexoDb) => void,
  options: SeedDbOptions = {},
): AnexoDb {
  const db = createDefaultDb(options.now ?? 1_000);
  customize?.(db);
  useDbStore.setState({
    db,
    hydrated: options.hydrated ?? true,
    error: options.error ?? null,
  });
  return db;
}

export function resetOverlayStores(): void {
  cleanup();
  useDbStore.setState({ db: createDefaultDb(), hydrated: false, error: null });
  useUiStore.setState(useUiStore.getInitialState(), true);
  useToastStore.setState({ toast: null, undoStack: [] });
}

export function makePrompt(
  overrides: Partial<Prompt> & Pick<Prompt, 'id' | 'label' | 'content'>,
): Prompt {
  return {
    source: 'manual',
    sourceMessageId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

export function makeFolder(overrides: Partial<Folder> & Pick<Folder, 'id' | 'name'>): Folder {
  return {
    color: null,
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

export function makeConversationSummary(
  overrides: Partial<ConversationSummary> & Pick<ConversationSummary, 'id' | 'title'>,
): ConversationSummary {
  return {
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
    ...overrides,
  };
}
