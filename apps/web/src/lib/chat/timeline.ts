// How a conversation's messages are laid out: day dividers, the "New" divider at the first
// unread message, and runs of messages by one author that share a single header.

/** What the layout needs of a message; pending (unsent) ones have no seq yet. */
export type TimelineEntry = {
  id: string
  seq: number | null
  authorId: string
  createdAt: string
}

export type TimelineItem<T extends TimelineEntry> =
  | { kind: "day"; key: string; day: string }
  | { kind: "new"; key: string }
  | {
      kind: "message"
      key: string
      entry: T
      /** Continues the previous message's run, so it is drawn without the author header. */
      continued: boolean
    }

/** Messages by the same author closer together than this share one header. */
export const GROUP_WINDOW_MS = 5 * 60_000

/** The local calendar day of a timestamp, as YYYY-MM-DD. */
export function localDay(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Lays out messages (oldest first). `unreadAfterSeq` is the read position when the conversation
 * was opened: the "New" divider goes before the first later message by someone else.
 */
export function buildTimeline<T extends TimelineEntry>(
  entries: readonly T[],
  { unreadAfterSeq, meId }: { unreadAfterSeq: number | null; meId: string },
): TimelineItem<T>[] {
  const items: TimelineItem<T>[] = []
  let previous: T | null = null
  let newPlaced = unreadAfterSeq === null
  for (const entry of entries) {
    let broken = false
    const day = localDay(entry.createdAt)
    if (!previous || localDay(previous.createdAt) !== day) {
      items.push({ kind: "day", key: `day-${day}`, day })
      broken = true
    }
    if (
      !newPlaced &&
      entry.seq !== null &&
      unreadAfterSeq !== null &&
      entry.seq > unreadAfterSeq &&
      entry.authorId !== meId
    ) {
      items.push({ kind: "new", key: "new" })
      newPlaced = true
      broken = true
    }
    const continued =
      !broken &&
      previous !== null &&
      previous.authorId === entry.authorId &&
      Date.parse(entry.createdAt) - Date.parse(previous.createdAt) < GROUP_WINDOW_MS
    items.push({ kind: "message", key: entry.id, entry, continued })
    previous = entry
  }
  return items
}

/** "Today", "Yesterday", "Monday, Nov 3", or with the year when it is not this one. */
export function dayLabel(day: string, now = new Date()): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number]
  const date = new Date(y, m - 1, d)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diff = Math.round((today.getTime() - date.getTime()) / 86_400_000)
  if (diff === 0) return "Today"
  if (diff === 1) return "Yesterday"
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    ...(y === now.getFullYear() ? {} : { year: "numeric" }),
  })
}

/** The time of day a message was sent, like "14:05" or "2:05 PM" by locale. */
export function messageTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}
