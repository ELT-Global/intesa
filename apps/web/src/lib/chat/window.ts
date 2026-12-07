import type { ChatMessage } from "@intesa/api/schemas"
import type { MessageWindow } from "./api"

// Pure operations on the cached window of a conversation (see MessageWindow). Seqs grow by one
// per message but deleted messages leave gaps, so contiguity is judged by overlap, not by +1.

const bySeq = (a: ChatMessage, b: ChatMessage) => a.seq - b.seq

function dedupe(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Map<string, ChatMessage>()
  for (const m of messages) seen.set(m.id, m)
  return [...seen.values()].sort(bySeq)
}

/**
 * Folds a freshly fetched newest page into what is cached. Older messages already loaded stay
 * when the page reaches back to them; messages that arrived over the socket while the page was
 * in flight (newer than its last) stay too.
 */
export function mergeNewest(
  existing: MessageWindow | undefined,
  page: MessageWindow,
): MessageWindow {
  const first = page.messages[0]
  const last = page.messages.at(-1)
  if (!existing || existing.hasNewer || !first || !last) return page
  const older = existing.messages.filter((m) => m.seq < first.seq)
  const newer = existing.messages.filter((m) => m.seq > last.seq)
  const newestOlder = older.at(-1)
  // Without overlap there may be a hole between what is cached and the page; start over.
  const touches =
    !page.hasOlder ||
    existing.messages.some((m) => m.seq >= first.seq && m.seq <= last.seq) ||
    (newestOlder !== undefined && newestOlder.seq >= first.seq - 1)
  if (!touches) return { ...page, messages: dedupe([...page.messages, ...newer]) }
  return {
    messages: dedupe([...older, ...page.messages, ...newer]),
    hasOlder: older.length > 0 ? existing.hasOlder : page.hasOlder,
    hasNewer: false,
  }
}

/** Adds a new message; a window that does not reach the newest messages is left alone. */
export function insertMessage(window: MessageWindow, message: ChatMessage): MessageWindow {
  if (window.messages.some((m) => m.id === message.id)) return replaceMessage(window, message)
  if (window.hasNewer) return window
  return { ...window, messages: dedupe([...window.messages, message]) }
}

export function replaceMessage(window: MessageWindow, message: ChatMessage): MessageWindow {
  if (!window.messages.some((m) => m.id === message.id)) return window
  return { ...window, messages: window.messages.map((m) => (m.id === message.id ? message : m)) }
}

export function removeMessage(window: MessageWindow, messageId: string): MessageWindow {
  if (!window.messages.some((m) => m.id === messageId)) return window
  return { ...window, messages: window.messages.filter((m) => m.id !== messageId) }
}

export function prependOlder(window: MessageWindow, page: MessageWindow): MessageWindow {
  return {
    messages: dedupe([...page.messages, ...window.messages]),
    hasOlder: page.hasOlder,
    hasNewer: window.hasNewer,
  }
}

export function appendNewer(window: MessageWindow, page: MessageWindow): MessageWindow {
  return {
    messages: dedupe([...window.messages, ...page.messages]),
    hasOlder: window.hasOlder,
    hasNewer: page.hasNewer,
  }
}
