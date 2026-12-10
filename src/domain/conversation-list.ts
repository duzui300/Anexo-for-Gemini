import type { ConversationSummary } from '@/types/conversation';

/**
 * Concatenate conversation lists in priority order, keeping the first copy of each id.
 * Server search results go first because they include content matches the loaded index
 * cannot see; local matches are appended as a fallback.
 */
export function mergeConversationSummaries(
  ...lists: ConversationSummary[][]
): ConversationSummary[] {
  const seen = new Set<string>();
  const result: ConversationSummary[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}
