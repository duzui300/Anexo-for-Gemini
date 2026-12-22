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
    queryFn: ({ pageParam, signal }: { pageParam: string | null; signal?: AbortSignal }) =>
      listConversationPage({ cursor: pageParam, limit: PAGE_SIZE, account, signal }),
    initialPageParam: null as string | null,
    // The adapter returns the id of the last item it handed out; the next page
    // starts after it. Ids survive Gemini re-ordering or growing its list.
    getNextPageParam: (lastPage: ConversationPage) => lastPage.cursor ?? undefined,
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

function patchPages(
  data: InfiniteData<ConversationPage> | undefined,
  id: string,
  patch: ConversationPatch,
): InfiniteData<ConversationPage> | undefined {
  if (!data) return data;

  const remove = patch.isArchived === true || patch.isVisible === false;
  return {
    ...data,
    pages: data.pages.map((page) => {
      const found = remove && page.items.some((item) => item.id === id);
      return {
        ...page,
        items: remove
          ? page.items.filter((item) => item.id !== id)
          : page.items.map((item) =>
              item.id === id
                ? {
                    ...item,
                    ...(patch.title !== undefined ? { title: patch.title } : {}),
                    ...(patch.isStarred !== undefined ? { isStarred: patch.isStarred } : {}),
                    ...(patch.gizmoId !== undefined ? { gizmoId: patch.gizmoId } : {}),
                  }
                : item,
            ),
        total: found && page.total !== null ? Math.max(0, page.total - 1) : page.total,
      };
    }),
  };
}

function removeFromPages(
  data: InfiniteData<ConversationPage> | undefined,
  id: string,
): InfiniteData<ConversationPage> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => {
      const found = page.items.some((item) => item.id === id);
      return {
        ...page,
        items: page.items.filter((item) => item.id !== id),
        total: found && page.total !== null ? Math.max(0, page.total - 1) : page.total,
      };
    }),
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
