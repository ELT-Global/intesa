import { SqliteAdapter, sql } from "kysely"
import type { ChatRuntime } from "./chat/runtime"
import { CHAT_RESTART_CLOSE_CODE } from "./chat/schemas"
import type { Db } from "./db"
import type { PushRuntime } from "./push/service"

type Log = (msg: string, extra?: Record<string, unknown>) => void

// Stops the process without losing anything, for deploys (SIGTERM) and Ctrl+C:
//  1. chat sockets are closed with "service restart", so clients reconnect to the next process
//     and refetch what they missed;
//  2. the server stops taking connections and lets in-flight requests finish;
//  3. background chat work and push notifications settle, and buffered read positions are
//     written;
//  4. SQLite folds its write-ahead log into the database file, then the database closes.
// Every step runs even if an earlier one fails.
export async function shutdown({
  server,
  chat,
  push,
  db,
  log,
}: {
  server: { stop(closeActiveConnections?: boolean): Promise<void> }
  chat: ChatRuntime
  push: PushRuntime
  db: Db
  log: Log
}) {
  const step = async (name: string, fn: () => unknown) => {
    try {
      await fn()
    } catch (err) {
      log("shutdown step failed", { step: name, error: String(err) })
    }
  }
  const sockets = chat.hub.connectionCount
  await step("close sockets", () => chat.hub.closeAll(CHAT_RESTART_CLOSE_CODE, "Server restarting"))
  await step("stop server", () => server.stop())
  const pending = {
    jobs: chat.pendingJobs,
    reads: chat.reads.size,
    pushes: push.pendingJobs,
  }
  // Together, so both fit in the time a deploy allows.
  await Promise.all([
    step("drain chat", () => chat.drain()),
    step("drain push", () => push.drain()),
  ])
  await step("checkpoint", async () => {
    if (db.getExecutor().adapter instanceof SqliteAdapter) {
      await sql`pragma wal_checkpoint(truncate)`.execute(db)
    }
  })
  await step("close database", () => db.destroy())
  log("shutdown complete", { sockets, ...pending })
}
