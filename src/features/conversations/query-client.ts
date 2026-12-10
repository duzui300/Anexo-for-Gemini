import { QueryClient } from '@tanstack/react-query';

export const conversationQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The Gemini adapter reads the rendered DOM, which changes as the user
      // chats and navigates. A cached empty page must not hide a new
      // conversation for 30 seconds, so every re-enable refetches.
      staleTime: 0,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
