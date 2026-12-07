// Who is typing where. A typing event says "typing now"; it lapses after TYPING_TTL_MS unless
// another arrives (clients send one at most every TYPING_SEND_EVERY_MS while typing).

export const TYPING_TTL_MS = 5000
export const TYPING_SEND_EVERY_MS = 3000

const EMPTY: readonly string[] = []

export class TypingStore {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  // Per channel, a list that is only replaced when it changes (a stable snapshot for React).
  private readonly lists = new Map<string, readonly string[]>()
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  get(channelId: string): readonly string[] {
    return this.lists.get(channelId) ?? EMPTY
  }

  start(channelId: string, userId: string) {
    const id = `${channelId}:${userId}`
    clearTimeout(this.timers.get(id))
    this.timers.set(
      id,
      setTimeout(() => this.stop(channelId, userId), TYPING_TTL_MS),
    )
    const list = this.get(channelId)
    if (!list.includes(userId)) this.set(channelId, [...list, userId])
  }

  /** They sent the message they were typing, or went quiet. */
  stop(channelId: string, userId: string) {
    const id = `${channelId}:${userId}`
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    const list = this.get(channelId)
    if (list.includes(userId))
      this.set(
        channelId,
        list.filter((u) => u !== userId),
      )
  }

  private set(channelId: string, list: readonly string[]) {
    if (list.length) this.lists.set(channelId, list)
    else this.lists.delete(channelId)
    for (const l of this.listeners) l()
  }
}

/** "Alan is typing…", "Alan and Bea are typing…", "Several people are typing…". */
export function typingLabel(names: readonly string[]): string | null {
  if (names.length === 0) return null
  if (names.length === 1) return `${names[0]} is typing…`
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`
  return "Several people are typing…"
}
