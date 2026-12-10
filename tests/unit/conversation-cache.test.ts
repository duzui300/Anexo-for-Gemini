import { describe, expect, it } from 'vitest';
import { mergeCachedSummaries } from '../../src/gemini/conversation-cache';
import type { ConversationSummary } from '../../src/types/conversation';

function summary(id: string, title: string): ConversationSummary {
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

describe('mergeCachedSummaries', () => {
  it('keeps live order and appends cached conversations once', () => {
    const live = [summary('a', 'Live A'), summary('b', 'Live B')];
    const cached = [summary('b', 'Stale B'), summary('c', 'Cached C')];

    const merged = mergeCachedSummaries(live, cached);
    expect(merged.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(merged[1]?.title).toBe('Live B');
  });

  it('returns the live list when the cache is empty', () => {
    const live = [summary('a', 'A')];
    expect(mergeCachedSummaries(live, [])).toEqual(live);
  });

  it('returns cached conversations when the sidebar renders none', () => {
    const cached = [summary('a', 'A'), summary('b', 'B')];
    expect(mergeCachedSummaries([], cached).map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('fills a blank live title from the cached title', () => {
    const live = [summary('a', ''), summary('b', 'Live B')];
    const cached = [summary('a', 'Cached A')];

    const merged = mergeCachedSummaries(live, cached);
    expect(merged.map((item) => item.id)).toEqual(['a', 'b']);
    expect(merged[0]?.title).toBe('Cached A');
    expect(merged[1]?.title).toBe('Live B');
  });
});
