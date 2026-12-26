import { request } from '@/platform/messaging';

const MAX_KNOWN_IDS = 2_000;

export async function rememberFolderForNewChat(
  folderId: string,
  knownIds: Iterable<string>,
  fromId: string | null,
): Promise<void> {
  const dedupedKnownIds = Array.from(new Set(knownIds)).slice(0, MAX_KNOWN_IDS);
  try {
    await request<boolean>({
      type: 'tabSession:setPendingFolder',
      payload: {
        folderId,
        knownIds: dedupedKnownIds,
        fromId,
      },
    });
  } catch {
    // Background session storage may be unavailable; the chat still opens.
  }
}

export async function clearPendingFolderForNewChat(): Promise<void> {
  try {
    await request<boolean>({ type: 'tabSession:clearPendingFolder' });
  } catch {
    // Ignore messaging failures.
  }
}

/**
 * Consume the pending folder for a conversation URL. The pending record survives the
 * current conversation and other DB updates: it is only consumed by a different
 * conversation that was not already in the list when the new-chat link was clicked.
 */
export async function takePendingFolderAssignment(conversationId: string): Promise<string | null> {
  try {
    return await request<string | null>({
      type: 'tabSession:takePendingFolder',
      conversationId,
    });
  } catch {
    return null;
  }
}
