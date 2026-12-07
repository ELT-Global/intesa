import type { ChatChannelSummary, ChatMessage } from "@intesa/api/schemas"
import type { ChatConversations } from "./api"

// Pure updates to the cached conversation list as events come in.

/**
 * What the Chat nav item shows: a count of unread direct messages plus unread mentions, or
 * just a dot when only channel chatter is unread.
 */
export function chatBadge(conversations: readonly ChatChannelSummary[]): {
  count: number
  dot: boolean
} {
  let count = 0
  let channelUnread = false
  for (const c of conversations) {
    if (c.kind === "direct") count += c.unread
    else {
      count += c.mentions
      if (c.unread > 0) channelUnread = true
    }
  }
  return { count, dot: count === 0 && channelUnread }
}

/**
 * Records a new message on its conversation. Only messages past the known newest seq count,
 * so the same message arriving by HTTP and by socket is counted once. `reading` is true while
 * the person is looking at the bottom of that conversation, where it is read on arrival.
 */
export function withMessage(
  data: ChatConversations,
  message: ChatMessage,
  { meId, reading }: { meId: string; reading: boolean },
): ChatConversations {
  let changed = false
  const conversations = data.conversations.map((c) => {
    if (c.id !== message.channelId || message.seq <= c.lastSeq) return c
    changed = true
    const theirs = message.author.id !== meId
    const counts = theirs && !reading
    return {
      ...c,
      lastSeq: message.seq,
      lastMessageAt: message.createdAt,
      lastMessage: {
        authorId: message.author.id,
        body: message.body,
        createdAt: message.createdAt,
        ...filesOf(message),
      },
      lastReadSeq: theirs ? c.lastReadSeq : Math.max(c.lastReadSeq, message.seq),
      unread: counts ? c.unread + 1 : c.unread,
      mentions: counts && message.mentions.includes(meId) ? c.mentions + 1 : c.mentions,
    }
  })
  return changed ? { ...data, conversations } : data
}

const filesOf = (message: ChatMessage) => ({
  attachmentCount: message.attachments.length,
  firstAttachmentName: message.attachments[0]?.name ?? null,
})

/** An edit to the newest message (its text, or a file removed) changes the preview. */
export function withEditedMessage(data: ChatConversations, message: ChatMessage) {
  let changed = false
  const conversations = data.conversations.map((c) => {
    if (c.id !== message.channelId || c.lastSeq !== message.seq || !c.lastMessage) return c
    changed = true
    return { ...c, lastMessage: { ...c.lastMessage, body: message.body, ...filesOf(message) } }
  })
  return changed ? { ...data, conversations } : data
}

/**
 * Marks a conversation read up to `seq`. Returns null when what is left unread cannot be told
 * from here (read only part of the way), so the caller refetches.
 */
export function withRead(
  data: ChatConversations,
  channelId: string,
  seq: number,
): ChatConversations | null {
  const c = data.conversations.find((x) => x.id === channelId)
  if (!c) return data
  if (seq < c.lastSeq) return null
  return {
    ...data,
    conversations: data.conversations.map((x) =>
      x.id === channelId
        ? { ...x, lastReadSeq: Math.max(x.lastReadSeq, seq), unread: 0, mentions: 0 }
        : x,
    ),
  }
}

/**
 * The pinned messages of a conversation after a change to one message: in the list while it is
 * pinned, most recently pinned first, and out of it once unpinned.
 */
export function withPinChange(pins: readonly ChatMessage[], message: ChatMessage): ChatMessage[] {
  const rest = pins.filter((m) => m.id !== message.id)
  if (!message.pinned) return rest.length === pins.length ? (pins as ChatMessage[]) : rest
  return [...rest, message].sort((a, b) => (b.pinned?.at ?? "").localeCompare(a.pinned?.at ?? ""))
}

export function withoutConversation(data: ChatConversations, channelId: string) {
  return { ...data, conversations: data.conversations.filter((c) => c.id !== channelId) }
}
