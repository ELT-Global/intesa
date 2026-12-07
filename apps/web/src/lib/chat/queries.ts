import { keepPreviousData, type QueryClient, queryOptions } from "@tanstack/react-query"
import { chatApi, chatKeys, type MessageWindow } from "./api"
import { mergeNewest } from "./window"

export const conversationsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: chatKeys.conversations(workspaceId),
    queryFn: () => chatApi.conversations(workspaceId),
    // The socket keeps it current and every reconnect refetches it.
    staleTime: Infinity,
  })

export const browseChannelsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: chatKeys.browse(workspaceId),
    queryFn: () => chatApi.browse(workspaceId),
    staleTime: 0,
  })

export const channelQuery = (channelId: string) =>
  queryOptions({
    queryKey: chatKeys.channel(channelId),
    queryFn: () => chatApi.channel(channelId),
    staleTime: Infinity,
  })

/**
 * The cached window of a conversation. Refetching (on open, and after every reconnect) folds
 * the newest page into what is already loaded rather than dropping older pages. A window
 * opened around a search result is left as it is; scrolling down fills it in.
 */
export const messagesQuery = (qc: QueryClient, channelId: string) =>
  queryOptions({
    queryKey: chatKeys.messages(channelId),
    queryFn: async (): Promise<MessageWindow> => {
      const before = qc.getQueryData<MessageWindow>(chatKeys.messages(channelId))
      if (before?.hasNewer) return before
      const page = await chatApi.messages(channelId)
      // Read again: socket events may have added messages while the page was in flight.
      return mergeNewest(qc.getQueryData<MessageWindow>(chatKeys.messages(channelId)), page)
    },
    staleTime: Infinity,
  })

export const chatSearchQuery = (workspaceId: string, q: string) =>
  queryOptions({
    queryKey: chatKeys.search(workspaceId, q),
    queryFn: () => chatApi.search(workspaceId, q),
    enabled: q.trim().length > 0,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  })

/**
 * Pinned messages, most recently pinned first. Socket events keep the cached list current;
 * opening the list asks again in case some were missed.
 */
export const pinsQuery = (channelId: string) =>
  queryOptions({
    queryKey: chatKeys.pins(channelId),
    queryFn: () => chatApi.pins(channelId),
    staleTime: 0,
  })
