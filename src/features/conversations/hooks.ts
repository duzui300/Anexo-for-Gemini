import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import {
  QueryClientContext,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import {
  deleteConversation,
  getConversation,
  listConversationPage,
  patchConversation,
  searchConversationPage,
  type ConversationPage,
  type ConversationPageStatus,
  type ConversationPatch,
} from '@/gemini/conversations';
import { useCurrentAccountKey } from '@/gemini/use-current-conversation';
import { dispatchAndCommit } from '@/stores/actions';
import type { ConversationDetail, ConversationSummary } from '@/types/conversation';
import { conversationKeys } from './query-keys';

const PAGE_SIZE = 40;
const MAX_FALLBACK_ANCHORS = PAGE_SIZE * 2;
const CACHE_CURSOR_PREFIX = 'cache:';

export interface ConversationIndexPageParam {
  cursor: string | null;
  fallbackAnchors?: readonly string[];
}

export type ConversationIndexParam = string | ConversationIndexPageParam | null;

type PaginationPhase = 'live' | 'cache';

function isCacheCursor(cursor: string | null | undefined): boolean {
  return typeof cursor === 'string' && cursor.startsWith(CACHE_CURSOR_PREFIX);
}

function pageLiveItemCount(page: ConversationPage, previousPageWasCache: boolean): number {
  if (typeof page.liveItemCount === 'number') {
    return Math.max(0, Math.min(page.liveItemCount, page.items.length));
  }
  if (isCacheCursor(page.cursor) || previousPageWasCache) return 0;
  return page.items.length;
}

function phaseItemsForPage(
  page: ConversationPage,
  liveCount: number,
  phase: PaginationPhase,
): readonly ConversationSummary[] {
  return phase === 'live' ? page.items.slice(0, liveCount) : page.items.slice(liveCount);
}

function collectFallbackAnchors(allPages: readonly ConversationPage[], cursor: string): string[] {
  const phase: PaginationPhase = isCacheCursor(cursor) ? 'cache' : 'live';
  const activeAfterId =
    phase === 'cache' ? cursor.slice(CACHE_CURSOR_PREFIX.length) || null : cursor;
  const seen = new Set<string>();
  const anchors: string[] = [];
  let previousPageWasCache = false;

  for (const page of allPages) {
    const liveCount = pageLiveItemCount(page, previousPageWasCache);
    for (const item of phaseItemsForPage(page, liveCount, phase)) {
      if (item.id === activeAfterId || seen.has(item.id)) continue;
      seen.add(item.id);
      anchors.push(item.id);
    }
    previousPageWasCache =
      previousPageWasCache || isCacheCursor(page.cursor) || liveCount < page.items.length;
  }

  return anchors.length > MAX_FALLBACK_ANCHORS
    ? anchors.slice(anchors.length - MAX_FALLBACK_ANCHORS)
    : anchors;
}

export function lastConversationPageStatus(
  data: InfiniteData<ConversationPage> | undefined,
): ConversationPageStatus | null {
  return data?.pages.at(-1)?.status ?? null;
}

export function isPaginationPausedStatus(
  status: ConversationPageStatus | null | undefined,
): boolean {
  return status === 'timeout' || status === 'offline';
}

export function conversationIndexQueryOptions(account: string) {
  return {
    queryKey: conversationKeys.indexFor(account),
    queryFn: ({
      pageParam,
      signal,
    }: {
      pageParam: ConversationIndexParam;
      signal?: AbortSignal;
    }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : (pageParam?.cursor ?? null);
      const fallbackAnchors =
        typeof pageParam === 'object' && pageParam !== null ? pageParam.fallbackAnchors : undefined;
      return listConversationPage({
        cursor,
        fallbackAnchors,
        limit: PAGE_SIZE,
        account,
        signal,
      });
    },
    initialPageParam: null as ConversationIndexParam,
    // The adapter returns the id of the last item it handed out; the next page
    // starts after it. Recent same-phase fallback anchors let the adapter recover
    // if the boundary id vanished in Gemini before local removal reconciled it.
    getNextPageParam: (
      lastPage: ConversationPage,
      allPages: ConversationPage[],
    ): ConversationIndexParam | undefined => {
      if (!lastPage.cursor) return undefined;
      const fallbackAnchors = collectFallbackAnchors(allPages, lastPage.cursor);
      return fallbackAnchors.length > 0
        ? { cursor: lastPage.cursor, fallbackAnchors }
        : lastPage.cursor;
    },
  };
}

export function useConversationIndex(enabled: boolean) {
  const account = useCurrentAccountKey();
  const query = useInfiniteQuery({ ...conversationIndexQueryOptions(account), enabled });
  const pageStatus = lastConversationPageStatus(query.data);
  const paginationPaused = isPaginationPausedStatus(pageStatus);
  return {
    ...query,
    pageStatus,
    paginationPaused,
  };
}

export function useConversationIndexPageStatus(): ConversationPageStatus | null {
  const client = useContext(QueryClientContext);
  const account = useCurrentAccountKey();
  const queryKey = useMemo(() => conversationKeys.indexFor(account), [account]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!client) return () => {};
      return client.getQueryCache().subscribe(() => {
        onStoreChange();
      });
    },
    [client],
  );

  const getSnapshot = useCallback((): ConversationPageStatus | null => {
    if (!client) return null;
    const data = client.getQueryData<InfiniteData<ConversationPage>>(queryKey);
    return lastConversationPageStatus(data);
  }, [client, queryKey]);

  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export function useConversationDetail(id: string | null, enabled = true) {
  return useQuery({
    queryKey: conversationKeys.detail(id ?? 'none'),
    queryFn: () => getConversation(id!),
    enabled: Boolean(id) && enabled,
  });
}

export function useConversationSearch(query: string) {
  const account = useCurrentAccountKey();
  const trimmed = query.trim();
  return useInfiniteQuery({
    queryKey: conversationKeys.searchFor(account, trimmed),
    queryFn: ({ pageParam, signal }) =>
      searchConversationPage(trimmed, pageParam, { account, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    enabled: trimmed.length > 0,
  });
}

export function conversationItems(
  data: InfiniteData<ConversationPage> | undefined,
): ConversationSummary[] {
  if (!data) return [];
  const seen = new Set<string>();
  const result: ConversationSummary[] = [];
  for (const page of data.pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

function lastSurvivingPhaseItemId(
  pages: readonly ConversationPage[],
  liveCounts: readonly number[],
  upToIndex: number,
  phase: PaginationPhase,
): string | null {
  for (let i = upToIndex; i >= 0; i -= 1) {
    const items = phaseItemsForPage(pages[i]!, liveCounts[i]!, phase);
    const last = items[items.length - 1];
    if (last) return last.id;
  }
  return null;
}

function patchPages(
  data: InfiniteData<ConversationPage> | undefined,
  id: string,
  patch: ConversationPatch,
): InfiniteData<ConversationPage> | undefined {
  if (!data) return data;

  const remove = patch.isArchived === true || patch.isVisible === false;
  if (remove) return removeFromPages(data, id);

  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) =>
        item.id === id
          ? {
              ...item,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.isStarred !== undefined ? { isStarred: patch.isStarred } : {}),
              ...(patch.gizmoId !== undefined ? { gizmoId: patch.gizmoId } : {}),
            }
          : item,
      ),
    })),
  };
}

function removeFromPages(
  data: InfiniteData<ConversationPage> | undefined,
  id: string,
): InfiniteData<ConversationPage> | undefined {
  if (!data) return data;

  const cacheTarget = `${CACHE_CURSOR_PREFIX}${id}`;
  const nextPages: ConversationPage[] = [];
  const nextLiveCounts: number[] = [];
  let previousPageWasCache = false;

  for (let i = 0; i < data.pages.length; i += 1) {
    const page = data.pages[i]!;
    const liveCount = pageLiveItemCount(page, previousPageWasCache);
    let found = false;
    let removedLiveCount = 0;
    const nextItems: ConversationSummary[] = [];

    for (let j = 0; j < page.items.length; j += 1) {
      const item = page.items[j]!;
      if (item.id === id) {
        found = true;
        if (j < liveCount) removedLiveCount += 1;
        continue;
      }
      nextItems.push(item);
    }

    const nextLiveCount = liveCount - removedLiveCount;
    const updatedPage: ConversationPage = {
      ...page,
      items: nextItems,
      total: found && page.total !== null ? Math.max(0, page.total - 1) : page.total,
      ...(typeof page.liveItemCount === 'number' ? { liveItemCount: nextLiveCount } : {}),
    };

    nextPages.push(updatedPage);
    nextLiveCounts.push(nextLiveCount);

    if (page.cursor === id) {
      updatedPage.cursor = lastSurvivingPhaseItemId(nextPages, nextLiveCounts, i, 'live');
    } else if (page.cursor === cacheTarget) {
      const survivingCacheId = lastSurvivingPhaseItemId(nextPages, nextLiveCounts, i, 'cache');
      updatedPage.cursor = survivingCacheId
        ? `${CACHE_CURSOR_PREFIX}${survivingCacheId}`
        : CACHE_CURSOR_PREFIX;
    }

    previousPageWasCache =
      previousPageWasCache || isCacheCursor(page.cursor) || liveCount < page.items.length;
  }

  return {
    ...data,
    pages: nextPages,
  };
}

/** Remove deleted conversation ids from active React Query caches without resetting pages. */
export function removeConversationsFromQueryCache(
  client: QueryClient,
  ids: readonly string[],
): void {
  for (const id of ids) {
    client.setQueriesData<InfiniteData<ConversationPage>>(
      { queryKey: conversationKeys.index },
      (data) => removeFromPages(data, id),
    );
    client.setQueriesData<InfiniteData<ConversationPage>>(
      { queryKey: conversationKeys.searchPrefix },
      (data) => removeFromPages(data, id),
    );
    client.removeQueries({ queryKey: conversationKeys.detail(id) });
  }
}

export function useConversationDelete() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      await deleteConversation(id);
      await dispatchAndCommit({ kind: 'conversation/delete', conversationId: id });
      return id;
    },
    onSuccess: (id) => {
      removeConversationsFromQueryCache(client, [id]);
      // Gemini's sidebar can lag behind a local delete. Refetching right away
      // makes the row reappear, so let the next natural fetch reconcile.
    },
  });
}

export function useConversationPatch() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ConversationPatch }) =>
      patchConversation(id, patch),
    onMutate: async ({ id, patch }) => {
      await client.cancelQueries({ queryKey: conversationKeys.all });
      const previousIndex = client.getQueriesData<InfiniteData<ConversationPage>>({
        queryKey: conversationKeys.index,
      });
      const previousSearch = client.getQueriesData<InfiniteData<ConversationPage>>({
        queryKey: conversationKeys.searchPrefix,
      });
      const detailKey = conversationKeys.detail(id);
      const previousDetail = client.getQueryData<ConversationDetail | null>(detailKey);

      client.setQueriesData<InfiniteData<ConversationPage>>(
        { queryKey: conversationKeys.index },
        (data) => patchPages(data, id, patch),
      );
      client.setQueriesData<InfiniteData<ConversationPage>>(
        { queryKey: conversationKeys.searchPrefix },
        (data) => patchPages(data, id, patch),
      );
      const nextTitle = patch.title;
      if (previousDetail && nextTitle !== undefined) {
        const updated: ConversationDetail = { ...previousDetail, title: nextTitle };
        client.setQueryData(detailKey, updated);
      }

      return { previous: [...previousIndex, ...previousSearch], detailKey, previousDetail };
    },
    onError: (_error, _variables, context) => {
      for (const [key, data] of context?.previous ?? []) client.setQueryData(key, data);
      if (context && context.previousDetail !== undefined) {
        client.setQueryData(context.detailKey, context.previousDetail);
      }
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: conversationKeys.all });
    },
  });
}
