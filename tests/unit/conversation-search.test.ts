import { describe, expect, it } from 'vitest';
import {
  applyLocalActivityTimestamps,
  buildConversationSearchIndex,
  searchConversationsWithIndex,
  type ConversationSearchMetadata,
} from '../../src/domain/conversation-search';
import type { ConversationSummary } from '../../src/types/conversation';

function summary(id: string, title: string, updateTime: number | null = null): ConversationSummary {
  return {
    id,
    title,
    createTime: null,
    updateTime,
    isArchived: false,
    isStarred: false,
    gizmoId: null,
  };
}

function createMetadata(): ConversationSearchMetadata {
  return {
    folders: {
      root: {
        id: 'root',
        name: 'Engineering',
        color: '#1a73e8',
        parentId: null,
        order: 0,
        createdAt: 100,
        updatedAt: 100,
      },
      child: {
        id: 'child',
        name: 'Quantum Systems',
        color: '#188038',
        parentId: 'root',
        order: 0,
        createdAt: 100,
        updatedAt: 100,
      },
    },
    conversationFolders: {
      'conv-folder': 'child',
      'conv-multi': 'child',
    },
    notes: {
      n1: {
        id: 'n1',
        conversationId: 'conv-note-text',
        messageId: 'm1',
        messageIndex: 0,
        role: 'assistant',
        anchorText: 'Regular passage',
        text: 'Remember the Quantum retry budget',
        conversationTitle: 'Incident review',
        createdAt: 1_000,
        updatedAt: 5_000,
        orphaned: false,
      },
      n2: {
        id: 'n2',
        conversationId: 'conv-note-anchor',
        messageId: 'm2',
        messageIndex: 1,
        role: 'assistant',
        anchorText: 'Anchored Quantum excerpt in reply',
        text: 'Follow up with team',
        conversationTitle: 'Weekly sync',
        createdAt: 2_000,
        updatedAt: 2_000,
        orphaned: false,
      },
      n3: {
        id: 'n3',
        conversationId: 'conv-multi',
        messageId: 'm3',
        messageIndex: 0,
        role: 'user',
        anchorText: 'Quantum anchor',
        text: 'Quantum note',
        conversationTitle: 'Quantum roadmap',
        createdAt: 3_000,
        updatedAt: 3_000,
        orphaned: false,
      },
    },
    bookmarks: {
      b1: {
        id: 'b1',
        conversationId: 'conv-bookmark',
        messageId: 'm4',
        messageIndex: 2,
        role: 'assistant',
        preview: 'Saved Quantum benchmark table',
        conversationTitle: 'Perf benchmarks',
        createdAt: 8_000,
      },
    },
  };
}

describe('conversation-search', () => {
  it('matches across title, nested folder path, note text, note anchor, and bookmark preview case-insensitively', () => {
    const metadata = createMetadata();
    const index = buildConversationSearchIndex(metadata);
    const conversations = [
      summary('conv-bookmark', 'Perf benchmarks'),
      summary('conv-note-anchor', 'Weekly sync'),
      summary('conv-note-text', 'Incident review'),
      summary('conv-folder', 'Architecture notes'),
      summary('conv-title', 'Quantum compiler design'),
      summary('conv-unrelated', 'Grocery list'),
    ];

    const hits = searchConversationsWithIndex(conversations, '  qUaNtUm  ', index);

    expect(hits.map((hit) => [hit.conversation.id, hit.source])).toEqual([
      ['conv-title', 'title'],
      ['conv-folder', 'folder'],
      ['conv-note-anchor', 'note'],
      ['conv-note-text', 'note'],
      ['conv-bookmark', 'bookmark'],
    ]);
  });

  it('matches parent segment of a nested folder path', () => {
    const index = buildConversationSearchIndex(createMetadata());
    const conversations = [summary('conv-folder', 'Architecture notes')];

    const hits = searchConversationsWithIndex(conversations, 'engineering', index);

    expect(hits).toEqual([
      {
        conversation: conversations[0],
        source: 'folder',
      },
    ]);
  });

  it('prefers title as primary match source when both title and metadata match', () => {
    const index = buildConversationSearchIndex(createMetadata());
    const conversations = [summary('conv-multi', 'Quantum roadmap')];

    const hits = searchConversationsWithIndex(conversations, 'quantum', index);

    expect(hits).toEqual([
      {
        conversation: conversations[0],
        source: 'title',
      },
    ]);
  });

  it('returns empty results for blank queries', () => {
    const index = buildConversationSearchIndex(createMetadata());
    expect(searchConversationsWithIndex([summary('a', 'Alpha')], '   ', index)).toEqual([]);
  });

  it('scales cleanly across 500 cached conversations', () => {
    const metadata = createMetadata();
    const conversations: ConversationSummary[] = [];
    for (let i = 0; i < 500; i += 1) {
      conversations.push(summary(`c-${i}`, `Conversation ${i}`));
    }
    conversations[499] = summary('conv-bookmark', 'Perf benchmarks');
    conversations[250] = summary('conv-title', 'Quantum needle');

    const index = buildConversationSearchIndex(metadata);
    const hits = searchConversationsWithIndex(conversations, 'quantum', index);

    expect(hits.map((hit) => [hit.conversation.id, hit.source])).toEqual([
      ['conv-title', 'title'],
      ['conv-bookmark', 'bookmark'],
    ]);
  });
});

describe('applyLocalActivityTimestamps', () => {
  it('propagates newer note and bookmark timestamps while preserving newer lastSeen values', () => {
    const index = buildConversationSearchIndex(createMetadata());
    const conversations = [
      summary('conv-note-text', 'Incident review', 1_500),
      summary('conv-bookmark', 'Perf benchmarks', 10_000),
      summary('conv-note-anchor', 'Weekly sync', null),
      summary('conv-plain', 'Plain chat', 4_000),
      summary('conv-null', 'No activity', null),
    ];

    const enriched = applyLocalActivityTimestamps(conversations, index);

    expect(enriched.map((item) => [item.id, item.updateTime])).toEqual([
      ['conv-note-text', 5_000],
      ['conv-bookmark', 10_000],
      ['conv-note-anchor', 2_000],
      ['conv-plain', 4_000],
      ['conv-null', null],
    ]);
  });
});
