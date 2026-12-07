import type { ChatAttachment } from "@intesa/api/schemas"

// Unsent composer text per conversation, kept in localStorage so switching conversations or
// reloading does not throw it away. Files already uploaded for it are kept too: they stay
// pending on the server (for a day) until a message is sent with them.

export type Draft = { text: string; mentions: [string, string][]; attachments: ChatAttachment[] }

const key = (channelId: string) => `intesa-chat-draft:${channelId}`

export const isAttachment = (v: unknown): v is ChatAttachment => {
  const a = v as ChatAttachment
  return (
    typeof a === "object" &&
    a !== null &&
    typeof a.id === "string" &&
    typeof a.name === "string" &&
    typeof a.mimeType === "string" &&
    typeof a.size === "number" &&
    typeof a.url === "string" &&
    a.url.startsWith("/api/chat/attachments/")
  )
}

/** A stored draft, or null when there is none or it does not look like one. */
export function parseDraft(raw: unknown): Draft | null {
  const d = raw as Partial<Draft> | null
  if (!d || typeof d.text !== "string" || !Array.isArray(d.mentions)) return null
  const mentions = d.mentions.filter(
    (m): m is [string, string] =>
      Array.isArray(m) && typeof m[0] === "string" && typeof m[1] === "string",
  )
  const attachments = Array.isArray(d.attachments) ? d.attachments.filter(isAttachment) : []
  return { text: d.text, mentions, attachments }
}

export function readDraft(channelId: string): Draft | null {
  try {
    return parseDraft(JSON.parse(localStorage.getItem(key(channelId)) ?? "null"))
  } catch {
    return null
  }
}

export function writeDraft(channelId: string, draft: Draft) {
  try {
    if (draft.text.trim() || draft.attachments.length) {
      localStorage.setItem(key(channelId), JSON.stringify(draft))
    } else localStorage.removeItem(key(channelId))
  } catch {}
}
