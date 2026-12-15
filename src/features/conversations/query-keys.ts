export const conversationKeys = {
  all: ['conversations'] as const,
  /** Prefix shared by every account's index query. */
  index: ['conversations', 'index'] as const,
  indexFor: (account: string) => ['conversations', 'index', account] as const,
  detail: (id: string) => ['conversations', 'detail', id] as const,
  /** Prefix shared by every account's search queries. */
  searchPrefix: ['conversations', 'search'] as const,
  searchFor: (account: string, query: string) =>
    ['conversations', 'search', account, query] as const,
};
