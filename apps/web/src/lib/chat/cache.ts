import type { QueryClient } from "@tanstack/react-query"
import { type ChatConversations, type ChatMessage, chatKeys, type MessageWindow } from "./api"
import {
  withEditedMessage,
  withMessage,
  withoutConversation,
  withPinChange,
  withRead,
} from "./summaries"
import { insertMessage, removeMessage, replaceMessage } from "./window"

// Applies chat changes (from the socket or from our own requests) to the query caches.

function conversationsOf(qc: QueryClient, workspaceId: string) {
  return qc.getQueryData<ChatConversations>(chatKeys.conversations(workspaceId))
}

/** A new message: into the open window, and onto its conversation's summary. */
export function applyCreated(
  qc: QueryClient,
  workspaceId: string,
  message: ChatMessage,
  opts: { meId: string; reading: boolean },
) {
  qc.setQueryData<MessageWindow>(chatKeys.messages(message.channelId), (w) =>
    w ? insertMessage(w, message) : w,
  )
  const data = conversationsOf(qc, workspaceId)
  if (!data) return
  if (!data.conversations.some((c) => c.id === message.channelId)) {
    // A conversation we did not know about: a first direct message, or a channel we were added to.
    void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspaceId) })
    return
  }
  qc.setQueryData(chatKeys.conversations(workspaceId), withMessage(data, message, opts))
}

/** An edit, a pin or unpin, a file removed, or link previews arriving. */
export function applyUpdated(qc: QueryClient, workspaceId: string, message: ChatMessage) {
  qc.setQueryData<MessageWindow>(chatKeys.messages(message.channelId), (w) =>
    w ? replaceMessage(w, message) : w,
  )
  qc.setQueryData<ChatConversations>(chatKeys.conversations(workspaceId), (d) =>
    d ? withEditedMessage(d, message) : d,
  )
  qc.setQueryData<ChatMessage[]>(chatKeys.pins(message.channelId), (pins) =>
    pins ? withPinChange(pins, message) : pins,
  )
}

export function applyDeleted(
  qc: QueryClient,
  workspaceId: string,
  channelId: string,
  messageId: string,
) {
  qc.setQueryData<MessageWindow>(chatKeys.messages(channelId), (w) =>
    w ? removeMessage(w, messageId) : w,
  )
  qc.setQueryData<ChatMessage[]>(chatKeys.pins(channelId), (pins) =>
    pins?.some((m) => m.id === messageId) ? pins.filter((m) => m.id !== messageId) : pins,
  )
  // Unread counts and the preview may both have changed; only the server knows.
  void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspaceId) })
}

export function applyRead(qc: QueryClient, workspaceId: string, channelId: string, seq: number) {
  const data = conversationsOf(qc, workspaceId)
  if (!data) return
  const next = withRead(data, channelId, seq)
  if (next) qc.setQueryData(chatKeys.conversations(workspaceId), next)
  else void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspaceId) })
}

export function applyChannelUpdated(qc: QueryClient, workspaceId: string, channelId: string) {
  // Also sent when its pinCount moves.
  void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) })
  void qc.invalidateQueries({ queryKey: chatKeys.pins(channelId) })
  void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspaceId) })
  void qc.invalidateQueries({ queryKey: chatKeys.browse(workspaceId) })
}

/** We left the channel, were removed from it, or it was deleted. */
export function applyChannelRemoved(qc: QueryClient, workspaceId: string, channelId: string) {
  qc.setQueryData<ChatConversations>(chatKeys.conversations(workspaceId), (d) =>
    d ? withoutConversation(d, channelId) : d,
  )
  qc.removeQueries({ queryKey: chatKeys.messages(channelId) })
  qc.removeQueries({ queryKey: chatKeys.channel(channelId) })
  qc.removeQueries({ queryKey: chatKeys.pins(channelId) })
  void qc.invalidateQueries({ queryKey: chatKeys.browse(workspaceId) })
  void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspaceId) })
}
