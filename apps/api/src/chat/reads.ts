import type { Db } from "../db"

const key = (userId: string, channelId: string) => `${userId}\u0000${channelId}`

// Read positions are written behind: a client marks a conversation read for nearly every
// message that arrives while it is open, so marks are kept in memory and written together a
// moment later. Anything that reads positions flushes first, and shutdown flushes the rest, so
// a deploy never loses one.
export class ReadCursors {
  private pending = new Map<string, { userId: string; channelId: string; seq: number }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private flushing: Promise<void> = Promise.resolve()

  constructor(
    private readonly db: Db,
    private readonly delayMs = 1000,
  ) {}

  get size() {
    return this.pending.size
  }

  // Positions only move forward.
  mark(userId: string, channelId: string, seq: number) {
    const k = key(userId, channelId)
    const current = this.pending.get(k)
    if (current && current.seq >= seq) return
    this.pending.set(k, { userId, channelId, seq })
    this.schedule()
  }

  private schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => void this.flush().catch(logFlushError), this.delayMs)
    // A pending flush must not keep the process alive; shutdown flushes explicitly.
    this.timer.unref?.()
  }

  // Writes every pending mark. Concurrent calls queue behind each other, so a caller that
  // awaits flush() sees its own marks written.
  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const batch = [...this.pending.values()]
    this.pending = new Map()
    const run = this.flushing.then(async () => {
      if (batch.length === 0) return
      try {
        await this.db.transaction().execute(async (trx) => {
          for (const { userId, channelId, seq } of batch) {
            await trx
              .updateTable("chatMembers")
              .set({ lastReadSeq: seq })
              .where("channelId", "=", channelId)
              .where("userId", "=", userId)
              .where("lastReadSeq", "<", seq)
              .execute()
          }
        })
      } catch (err) {
        // Keep the marks for the next flush rather than lose them.
        for (const m of batch) {
          const k = key(m.userId, m.channelId)
          const newer = this.pending.get(k)
          if (!newer || newer.seq < m.seq) this.pending.set(k, m)
        }
        this.schedule()
        throw err
      }
    })
    this.flushing = run.catch(() => {})
    return run
  }
}

function logFlushError(err: unknown) {
  console.error(
    JSON.stringify({ level: "error", msg: "chat read flush failed", error: String(err) }),
  )
}
