import type { Bookmark, Folder, Note } from '@/data/schema';
import type { ConversationSummary } from '@/types/conversation';
import { listFolderPaths } from './session-board';

export type ConversationMatchSource = 'title' | 'folder' | 'note' | 'bookmark';

export interface ConversationSearchMetadata {
  folders: Record<string, Folder>;
  conversationFolders: Record<string, string>;
  notes: Record<string, Note>;
  bookmarks: Record<string, Bookmark>;
}

export interface ConversationSearchIndex {
  readonly folderPathLowerByConversation: ReadonlyMap<string, string>;
  readonly noteTextsLowerByConversation: ReadonlyMap<string, readonly string[]>;
  readonly bookmarkPreviewsLowerByConversation: ReadonlyMap<string, readonly string[]>;
  readonly latestAnnotationTimeByConversation: ReadonlyMap<string, number>;
}

export interface ConversationSearchHit {
  conversation: ConversationSummary;
  source: ConversationMatchSource;
}

function pushToMapArray(map: Map<string, string[]>, key: string, value: string): void {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return;
  const list = map.get(key);
  if (list) list.push(normalized);
  else map.set(key, [normalized]);
}

function recordLatestTime(map: Map<string, number>, conversationId: string, time: number): void {
  if (!Number.isFinite(time) || time <= 0) return;
  const previous = map.get(conversationId);
  if (previous === undefined || time > previous) {
    map.set(conversationId, time);
  }
}

/**
 * Precompute normalized lowercase local metadata per conversation id so typing
 * in any search surface stays O(conversations) with simple substring checks.
 */
export function buildConversationSearchIndex(
  metadata: ConversationSearchMetadata,
): ConversationSearchIndex {
  const folderPathLowerByFolderId = new Map<string, string>();
  for (const row of listFolderPaths(metadata.folders)) {
    const normalized = row.fullPath.trim().toLowerCase();
    if (normalized) folderPathLowerByFolderId.set(row.folder.id, normalized);
  }

  const folderPathLowerByConversation = new Map<string, string>();
  for (const [conversationId, folderId] of Object.entries(metadata.conversationFolders)) {
    const path = folderPathLowerByFolderId.get(folderId);
    if (path) folderPathLowerByConversation.set(conversationId, path);
  }

  const noteTextsLowerByConversation = new Map<string, string[]>();
  const latestAnnotationTimeByConversation = new Map<string, number>();

  for (const note of Object.values(metadata.notes)) {
    pushToMapArray(noteTextsLowerByConversation, note.conversationId, note.text);
    if (note.anchorText) {
      pushToMapArray(noteTextsLowerByConversation, note.conversationId, note.anchorText);
    }
    recordLatestTime(
      latestAnnotationTimeByConversation,
      note.conversationId,
      Math.max(note.updatedAt, note.createdAt),
    );
  }

  const bookmarkPreviewsLowerByConversation = new Map<string, string[]>();
  for (const bookmark of Object.values(metadata.bookmarks)) {
    pushToMapArray(bookmarkPreviewsLowerByConversation, bookmark.conversationId, bookmark.preview);
    recordLatestTime(
      latestAnnotationTimeByConversation,
      bookmark.conversationId,
      bookmark.createdAt,
    );
  }

  return {
    folderPathLowerByConversation,
    noteTextsLowerByConversation,
    bookmarkPreviewsLowerByConversation,
    latestAnnotationTimeByConversation,
  };
}

function isSearchIndex(
  value: ConversationSearchIndex | Pick<ConversationSearchMetadata, 'notes' | 'bookmarks'>,
): value is ConversationSearchIndex {
  return 'latestAnnotationTimeByConversation' in value;
}

export function latestAnnotationTimeByConversation(
  notes: Record<string, Pick<Note, 'conversationId' | 'createdAt' | 'updatedAt'>>,
  bookmarks: Record<string, Pick<Bookmark, 'conversationId' | 'createdAt'>>,
): Map<string, number> {
  const latest = new Map<string, number>();
  for (const note of Object.values(notes)) {
    recordLatestTime(latest, note.conversationId, Math.max(note.updatedAt, note.createdAt));
  }
  for (const bookmark of Object.values(bookmarks)) {
    recordLatestTime(latest, bookmark.conversationId, bookmark.createdAt);
  }
  return latest;
}

/**
 * Propagate newer local note or bookmark timestamps into `ConversationSummary.updateTime`
 * while preserving existing local activity timestamps when no newer annotation exists.
 */
export function applyLocalActivityTimestamps(
  conversations: readonly ConversationSummary[],
  source: ConversationSearchIndex | Pick<ConversationSearchMetadata, 'notes' | 'bookmarks'>,
): ConversationSummary[] {
  const latestById = isSearchIndex(source)
    ? source.latestAnnotationTimeByConversation
    : latestAnnotationTimeByConversation(source.notes, source.bookmarks);
  if (latestById.size === 0) return conversations as ConversationSummary[];

  let changed = false;
  const next = conversations.map((conversation) => {
    const annotationTime = latestById.get(conversation.id);
    if (annotationTime === undefined) return conversation;
    const effective =
      conversation.updateTime === null
        ? annotationTime
        : Math.max(conversation.updateTime, annotationTime);
    if (effective === conversation.updateTime) return conversation;
    changed = true;
    return { ...conversation, updateTime: effective };
  });
  return changed ? next : (conversations as ConversationSummary[]);
}

/**
 * Return the highest-priority match source for a conversation against a
 * normalized lowercase query, or null if no field matches.
 */
export function matchConversationWithIndex(
  conversation: ConversationSummary,
  needle: string,
  index: ConversationSearchIndex,
): ConversationMatchSource | null {
  if (!needle) return null;
  if (conversation.title.toLowerCase().includes(needle)) return 'title';

  const folderPath = index.folderPathLowerByConversation.get(conversation.id);
  if (folderPath?.includes(needle)) return 'folder';

  const noteTexts = index.noteTextsLowerByConversation.get(conversation.id);
  if (noteTexts?.some((text) => text.includes(needle))) return 'note';

  const bookmarkPreviews = index.bookmarkPreviewsLowerByConversation.get(conversation.id);
  if (bookmarkPreviews?.some((preview) => preview.includes(needle))) return 'bookmark';

  return null;
}

/**
 * Match and rank conversations across title, folder path, note text/anchor,
 * and bookmark preview. Title matches rank ahead of folder, note, and bookmark
 * matches; ties preserve the original input order.
 */
export function searchConversationsWithIndex(
  conversations: readonly ConversationSummary[],
  query: string,
  index: ConversationSearchIndex,
): ConversationSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const buckets: Record<ConversationMatchSource, ConversationSearchHit[]> = {
    title: [],
    folder: [],
    note: [],
    bookmark: [],
  };

  for (const conversation of conversations) {
    const source = matchConversationWithIndex(conversation, needle, index);
    if (!source) continue;
    buckets[source].push({ conversation, source });
  }

  return [...buckets.title, ...buckets.folder, ...buckets.note, ...buckets.bookmark];
}
