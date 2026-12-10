import { describe, expect, it } from 'vitest';
import { mergeConversationSummaries } from '@/domain/conversation-list';
import type { ConversationSummary } from '@/types/conversation';

function summary(id: string, title = id): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime: null,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

describe('mergeConversationSummaries', () => {
  it('keeps server results first and dedupes later lists by id', () => {
    const merged = mergeConversationSummaries(
      [summary('server-only', 'Server match')],
      [summary('loaded', 'Local match'), summary('server-only', 'Server match')],
    );

    expect(merged.map((item) => item.id)).toEqual(['server-only', 'loaded']);
    expect(merged[0]?.title).toBe('Server match');
  });

  it('returns an empty list when every source is empty', () => {
    expect(mergeConversationSummaries([], [])).toEqual([]);
  });

  it('does not mutate the input lists', () => {
    const server = [summary('a')];
    const local = [summary('a'), summary('b')];

    mergeConversationSummaries(server, local);

    expect(server).toHaveLength(1);
    expect(local).toHaveLength(2);
  });
});
