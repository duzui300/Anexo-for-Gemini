import { applyCommand, type DbCommand } from '@/data/commands';
import type { AnexoDb, Folder } from '@/data/schema';
import { FOLDER_COLORS, folderColor } from '@/domain/folder-colors';

export type SessionAgentAction =
  | {
      type: 'create_folder';
      name: string;
      color?: string;
      parent?: string | null;
      conversationIds?: string[];
    }
  | {
      type: 'rename_folder';
      folder: string;
      name: string;
    }
  | {
      type: 'recolor_folder';
      folder: string;
      color: string;
    }
  | {
      type: 'move_folder';
      folder: string;
      parent: string | null;
    }
  | {
      type: 'delete_folder';
      folder: string;
      reassignTo?: string | null;
    }
  | {
      type: 'move_conversations';
      folder: string;
      conversationIds: string[];
    }
  | {
      type: 'unfile_conversations';
      conversationIds: string[];
    };

export interface ExtractedSessionAgentResponse {
  cleanAnswer: string;
  actions: SessionAgentAction[];
  truncated: boolean;
}

export type CompiledSessionAgentPreviewItem =
  | {
      kind: 'create_folder';
      folderName: string;
      parentName: string | null;
      conversationCount: number;
    }
  | {
      kind: 'rename_folder';
      fromName: string;
      toName: string;
    }
  | {
      kind: 'recolor_folder';
      folderName: string;
      color: string;
    }
  | {
      kind: 'move_folder';
      folderName: string;
      parentName: string | null;
    }
  | {
      kind: 'delete_folder';
      folderName: string;
      descendantFolderCount: number;
      totalFoldersDeleted: number;
      affectedConversationCount: number;
      reassignToName: string | null;
    }
  | {
      kind: 'move_conversations';
      folderName: string;
      conversationCount: number;
    }
  | {
      kind: 'unfile_conversations';
      conversationCount: number;
    };

export interface CompiledSessionAgentPlan {
  commands: DbCommand[];
  foldersCreated: number;
  foldersUpdated: number;
  foldersDeleted: number;
  conversationsMoved: number;
  conversationsUnfiled: number;
  skippedCount: number;
  previewItems: CompiledSessionAgentPreviewItem[];
  hasDestructiveActions: boolean;
}

const COLOR_BY_NAME: Record<string, (typeof FOLDER_COLORS)[number]> = {
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#f9ab00',
  green: '#188038',
  purple: '#9334e6',
  teal: '#007b83',
  orange: '#e8710a',
  pink: '#d01884',
  indigo: '#3f51b5',
  lime: '#7cb342',
  cyan: '#00acc1',
  brown: '#795548',
};

const MAX_ACTIONS = 60;
const MAX_FOLDER_NAME = 120;

export function resolvePaletteColor(raw: string | undefined, fallbackIndex = 0): string {
  if (!raw) return FOLDER_COLORS[fallbackIndex % FOLDER_COLORS.length]!;
  const trimmed = raw.trim().toLowerCase();
  if (Object.hasOwn(COLOR_BY_NAME, trimmed)) return COLOR_BY_NAME[trimmed]!;
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return folderColor(trimmed);
  return FOLDER_COLORS[fallbackIndex % FOLDER_COLORS.length]!;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const str = asNonEmptyString(item);
    if (str && !seen.has(str)) {
      seen.add(str);
      out.push(str);
    }
  }
  return out;
}

function parseRawAction(raw: unknown): SessionAgentAction | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const type = asNonEmptyString(obj.type);
  if (!type) return null;

  switch (type) {
    case 'create_folder': {
      const name = asNonEmptyString(obj.name);
      if (!name) return null;
      const color = asNonEmptyString(obj.color) ?? undefined;
      const parent = obj.parent === null ? null : (asNonEmptyString(obj.parent) ?? undefined);
      const conversationIds = asStringArray(obj.conversationIds);
      return {
        type: 'create_folder',
        name: name.slice(0, MAX_FOLDER_NAME),
        color,
        parent,
        conversationIds: conversationIds.length > 0 ? conversationIds : undefined,
      };
    }

    case 'rename_folder': {
      const folder = asNonEmptyString(obj.folder);
      const name = asNonEmptyString(obj.name);
      if (!folder || !name) return null;
      return { type: 'rename_folder', folder, name: name.slice(0, MAX_FOLDER_NAME) };
    }

    case 'recolor_folder': {
      const folder = asNonEmptyString(obj.folder);
      const color = asNonEmptyString(obj.color);
      if (!folder || !color) return null;
      return { type: 'recolor_folder', folder, color };
    }

    case 'move_folder': {
      const folder = asNonEmptyString(obj.folder);
      if (!folder) return null;
      const parent = obj.parent === null || obj.parent === '' ? null : asNonEmptyString(obj.parent);
      return { type: 'move_folder', folder, parent };
    }

    case 'delete_folder': {
      const folder = asNonEmptyString(obj.folder);
      if (!folder) return null;
      const reassignTo =
        obj.reassignTo === null || obj.reassignTo === ''
          ? null
          : (asNonEmptyString(obj.reassignTo) ?? undefined);
      return { type: 'delete_folder', folder, reassignTo };
    }

    case 'move_conversations': {
      const folder = asNonEmptyString(obj.folder);
      const conversationIds = asStringArray(obj.conversationIds);
      if (!folder || conversationIds.length === 0) return null;
      return { type: 'move_conversations', folder, conversationIds };
    }

    case 'unfile_conversations': {
      const conversationIds = asStringArray(obj.conversationIds);
      if (conversationIds.length === 0) return null;
      return { type: 'unfile_conversations', conversationIds };
    }

    default:
      return null;
  }
}

function parseJsonArrayOrSalvage(block: string): { items: unknown[]; truncated: boolean } {
  const trimmed = block.trim();
  if (!trimmed) return { items: [], truncated: false };

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return { items: parsed, truncated: false };
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { actions?: unknown }).actions)
    ) {
      return { items: (parsed as { actions: unknown[] }).actions, truncated: false };
    }
    return { items: [], truncated: false };
  } catch {
    // Salvage complete top-level JSON objects from a truncated array.
    const salvaged: unknown[] = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let start = -1;

    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = i;
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          const slice = trimmed.slice(start, i + 1);
          try {
            salvaged.push(JSON.parse(slice));
          } catch {
            // Skip malformed object slice.
          }
          start = -1;
        }
      }
    }

    return { items: salvaged, truncated: true };
  }
}

/**
 * Hides `<agent_actions>...</agent_actions>` (including an in-progress unclosed
 * block while streaming) so raw JSON tags never leak into visible chat prose.
 */
export function stripStreamingAgentTags(raw: string): string {
  const withoutClosed = raw.replace(/<agent_actions>[\s\S]*?<\/agent_actions>/gi, '');
  const openIndex = withoutClosed.search(/<agent_actions\b/i);
  const visible = openIndex >= 0 ? withoutClosed.slice(0, openIndex) : withoutClosed;
  return visible.replace(/\n{3,}/g, '\n\n').trim();
}

export function extractSessionAgentResponse(raw: string): ExtractedSessionAgentResponse {
  const closedRe = /<agent_actions>([\s\S]*?)<\/agent_actions>/gi;
  const collected: SessionAgentAction[] = [];
  let truncated = false;

  let match: RegExpExecArray | null;
  while ((match = closedRe.exec(raw)) !== null) {
    const parsed = parseJsonArrayOrSalvage(match[1] ?? '');
    if (parsed.truncated) truncated = true;
    for (const item of parsed.items) {
      const action = parseRawAction(item);
      if (action) collected.push(action);
    }
  }

  let remainder = raw.replace(closedRe, '');
  const openIdx = remainder.search(/<agent_actions>/i);
  if (openIdx >= 0) {
    truncated = true;
    const tail = remainder.slice(openIdx).replace(/^<agent_actions>/i, '');
    remainder = remainder.slice(0, openIdx);
    const parsed = parseJsonArrayOrSalvage(tail);
    for (const item of parsed.items) {
      const action = parseRawAction(item);
      if (action) collected.push(action);
    }
  }

  return {
    cleanAnswer: remainder.replace(/\n{3,}/g, '\n\n').trim(),
    actions: collected.slice(0, MAX_ACTIONS),
    truncated,
  };
}

function findFolderId(db: AnexoDb, ref: string): string | null {
  if (Object.hasOwn(db.folders, ref)) return ref;
  const lower = ref.trim().toLowerCase();
  for (const folder of Object.values(db.folders)) {
    if (folder.name.trim().toLowerCase() === lower) return folder.id;
  }
  return null;
}

function nextFolderOrder(db: AnexoDb, parentId: string | null): number {
  let max = -1;
  for (const folder of Object.values(db.folders)) {
    if (folder.parentId === parentId && folder.order > max) {
      max = folder.order;
    }
  }
  return max + 1;
}

function collectDescendantFolderIds(db: AnexoDb, rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.pop()!;
    for (const folder of Object.values(db.folders)) {
      if (folder.parentId === current && !result.has(folder.id)) {
        result.add(folder.id);
        queue.push(folder.id);
      }
    }
  }
  return result;
}

export function compileSessionAgentActions(
  actions: readonly SessionAgentAction[],
  currentDb: AnexoDb,
  knownConversationIds: ReadonlySet<string>,
  makeId: () => string = () => crypto.randomUUID(),
  now: () => number = () => Date.now(),
): CompiledSessionAgentPlan {
  let simDb = structuredClone(currentDb);
  const commands: DbCommand[] = [];
  const previewItems: CompiledSessionAgentPreviewItem[] = [];
  let foldersCreated = 0;
  let foldersUpdated = 0;
  let foldersDeleted = 0;
  let conversationsMoved = 0;
  let conversationsUnfiled = 0;
  let skippedCount = 0;

  const tryApply = (command: DbCommand): boolean => {
    try {
      simDb = applyCommand(simDb, command);
      commands.push(command);
      return true;
    } catch {
      skippedCount += 1;
      return false;
    }
  };

  for (const action of actions) {
    switch (action.type) {
      case 'create_folder': {
        const existingId = findFolderId(simDb, action.name);
        let targetFolderId: string | null = existingId;
        let createdNew = false;
        let parentName: string | null = null;

        if (!targetFolderId) {
          const parentId =
            action.parent === undefined || action.parent === null
              ? null
              : findFolderId(simDb, action.parent);
          parentName = parentId ? (simDb.folders[parentId]?.name ?? null) : null;
          const timestamp = now();
          const folder: Folder = {
            id: makeId(),
            name: action.name,
            color: resolvePaletteColor(action.color, Object.keys(simDb.folders).length),
            parentId,
            order: nextFolderOrder(simDb, parentId),
            createdAt: timestamp,
            updatedAt: timestamp,
          };
          if (tryApply({ kind: 'folder/create', folder })) {
            targetFolderId = folder.id;
            foldersCreated += 1;
            createdNew = true;
          }
        }

        let movedInAction = 0;
        if (targetFolderId && action.conversationIds) {
          for (const conversationId of action.conversationIds) {
            if (!knownConversationIds.has(conversationId)) {
              skippedCount += 1;
              continue;
            }
            if (simDb.conversationFolders[conversationId] === targetFolderId) continue;
            if (
              tryApply({
                kind: 'conversation/move',
                conversationId,
                folderId: targetFolderId,
              })
            ) {
              conversationsMoved += 1;
              movedInAction += 1;
            }
          }
        }

        if (createdNew && targetFolderId) {
          previewItems.push({
            kind: 'create_folder',
            folderName: simDb.folders[targetFolderId]?.name ?? action.name,
            parentName,
            conversationCount: movedInAction,
          });
        } else if (targetFolderId && movedInAction > 0) {
          previewItems.push({
            kind: 'move_conversations',
            folderName: simDb.folders[targetFolderId]?.name ?? action.name,
            conversationCount: movedInAction,
          });
        }
        break;
      }

      case 'rename_folder': {
        const id = findFolderId(simDb, action.folder);
        if (!id) {
          skippedCount += 1;
          break;
        }
        const fromName = simDb.folders[id]?.name ?? action.folder;
        if (fromName === action.name) break;
        if (tryApply({ kind: 'folder/update', id, patch: { name: action.name } })) {
          foldersUpdated += 1;
          previewItems.push({
            kind: 'rename_folder',
            fromName,
            toName: action.name,
          });
        }
        break;
      }

      case 'recolor_folder': {
        const id = findFolderId(simDb, action.folder);
        if (!id) {
          skippedCount += 1;
          break;
        }
        const color = resolvePaletteColor(action.color);
        const folderName = simDb.folders[id]?.name ?? action.folder;
        if (simDb.folders[id]?.color === color) break;
        if (tryApply({ kind: 'folder/update', id, patch: { color } })) {
          foldersUpdated += 1;
          previewItems.push({
            kind: 'recolor_folder',
            folderName,
            color,
          });
        }
        break;
      }

      case 'move_folder': {
        const id = findFolderId(simDb, action.folder);
        if (!id) {
          skippedCount += 1;
          break;
        }
        const parentId = action.parent === null ? null : findFolderId(simDb, action.parent);
        if (action.parent !== null && !parentId) {
          skippedCount += 1;
          break;
        }
        const folderName = simDb.folders[id]?.name ?? action.folder;
        const parentName = parentId ? (simDb.folders[parentId]?.name ?? null) : null;
        if (simDb.folders[id]?.parentId === parentId) break;
        if (
          tryApply({
            kind: 'folder/update',
            id,
            patch: { parentId, order: nextFolderOrder(simDb, parentId) },
          })
        ) {
          foldersUpdated += 1;
          previewItems.push({
            kind: 'move_folder',
            folderName,
            parentName,
          });
        }
        break;
      }

      case 'delete_folder': {
        const id = findFolderId(simDb, action.folder);
        if (!id) {
          skippedCount += 1;
          break;
        }
        const folderName = simDb.folders[id]?.name ?? action.folder;
        const removed = collectDescendantFolderIds(simDb, id);
        const rawReassignTo =
          action.reassignTo === undefined || action.reassignTo === null
            ? null
            : findFolderId(simDb, action.reassignTo);
        const effectiveReassignTo =
          rawReassignTo &&
          !removed.has(rawReassignTo) &&
          Object.hasOwn(simDb.folders, rawReassignTo)
            ? rawReassignTo
            : null;
        const reassignToName = effectiveReassignTo
          ? (simDb.folders[effectiveReassignTo]?.name ?? null)
          : null;

        let affectedConversationCount = 0;
        for (const folderId of Object.values(simDb.conversationFolders)) {
          if (removed.has(folderId)) affectedConversationCount += 1;
        }

        const totalFoldersDeleted = removed.size;
        const descendantFolderCount = Math.max(0, totalFoldersDeleted - 1);

        if (tryApply({ kind: 'folder/delete', id, reassignTo: effectiveReassignTo })) {
          foldersDeleted += totalFoldersDeleted;
          previewItems.push({
            kind: 'delete_folder',
            folderName,
            descendantFolderCount,
            totalFoldersDeleted,
            affectedConversationCount,
            reassignToName,
          });
        }
        break;
      }

      case 'move_conversations': {
        const folderId = findFolderId(simDb, action.folder);
        if (!folderId) {
          skippedCount += action.conversationIds.length;
          break;
        }
        const folderName = simDb.folders[folderId]?.name ?? action.folder;
        let movedInAction = 0;
        for (const conversationId of action.conversationIds) {
          if (!knownConversationIds.has(conversationId)) {
            skippedCount += 1;
            continue;
          }
          if (simDb.conversationFolders[conversationId] === folderId) continue;
          if (tryApply({ kind: 'conversation/move', conversationId, folderId })) {
            conversationsMoved += 1;
            movedInAction += 1;
          }
        }
        if (movedInAction > 0) {
          previewItems.push({
            kind: 'move_conversations',
            folderName,
            conversationCount: movedInAction,
          });
        }
        break;
      }

      case 'unfile_conversations': {
        let unfiledInAction = 0;
        for (const conversationId of action.conversationIds) {
          if (!knownConversationIds.has(conversationId)) {
            skippedCount += 1;
            continue;
          }
          if (!simDb.conversationFolders[conversationId]) continue;
          if (tryApply({ kind: 'conversation/move', conversationId, folderId: null })) {
            conversationsUnfiled += 1;
            unfiledInAction += 1;
          }
        }
        if (unfiledInAction > 0) {
          previewItems.push({
            kind: 'unfile_conversations',
            conversationCount: unfiledInAction,
          });
        }
        break;
      }

      default: {
        const _exhaustive: never = action;
        void _exhaustive;
      }
    }
  }

  return {
    commands,
    foldersCreated,
    foldersUpdated,
    foldersDeleted,
    conversationsMoved,
    conversationsUnfiled,
    skippedCount,
    previewItems,
    hasDestructiveActions: foldersDeleted > 0 || conversationsUnfiled > 0,
  };
}
