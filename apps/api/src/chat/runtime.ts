import type { Db } from "../db"
import { now } from "../db"
import { ChatHub } from "./hub"
import { ReadCursors } from "./reads"
import { channelMemberIds, loadMessage, sweepPendingAttachments } from "./service"
import { type FetchPreview, fetchPreview } from "./unfurl"

// Previews are fetched again after this long.
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000
// How often uploads never sent are looked for (they are deleted a day after upload).
const SWEEP_EVERY_MS = 60 * 60 * 1000

// The chat state a process keeps besides the database: open sockets, read positions not yet
// written, link previews being fetched, and the sweep of unsent uploads. `drain` settles all of
// it on shutdown.
export type ChatRuntime = ReturnType<typeof createChatRuntime>

export function createChatRuntime({
  db,
  preview = fetchPreview,
  readDelayMs,
  sweepEveryMs = SWEEP_EVERY_MS,
}: {
  db: Db
  preview?: FetchPreview
  readDelayMs?: number
  sweepEveryMs?: number
}) {
  const hub = new ChatHub()
  const reads = new ReadCursors(db, readDelayMs)
  const jobs = new Set<Promise<unknown>>()

  const track = (job: Promise<unknown>) => {
    const settled = job.catch((err) =>
      console.error(JSON.stringify({ level: "error", msg: "chat job failed", error: String(err) })),
    )
    jobs.add(settled)
    void settled.finally(() => jobs.delete(settled))
  }

  const sweep = () => track(sweepPendingAttachments(db))
  sweep()
  // Never keeps the process alive; drain stops it.
  const sweeper = setInterval(sweep, sweepEveryMs)
  sweeper.unref?.()

  // Fetches previews for a message's links that have none (or a stale one), then sends the
  // message again with its embeds.
  async function unfurl(workspaceId: string, messageId: string, urls: string[]) {
    if (urls.length === 0) return
    const known = await db
      .selectFrom("chatLinkPreviews")
      .select(["url", "fetchedAt"])
      .where("url", "in", urls)
      .execute()
    const fresh = new Set(
      known.filter((k) => Date.now() - Date.parse(k.fetchedAt) < PREVIEW_TTL_MS).map((k) => k.url),
    )
    const missing = urls.filter((u) => !fresh.has(u))
    if (missing.length === 0) return
    const results = await Promise.all(
      missing.map(async (url) => ({ url, preview: await preview(url).catch(() => null) })),
    )
    for (const { url, preview: p } of results) {
      const row = {
        status: p ? ("ok" as const) : ("failed" as const),
        kind: p?.kind ?? null,
        title: p?.title ?? null,
        description: p?.description ?? null,
        imageUrl: p?.imageUrl ?? null,
        siteName: p?.siteName ?? null,
        fetchedAt: now(),
      }
      await db
        .insertInto("chatLinkPreviews")
        .values({ url, ...row })
        .onConflict((oc) => oc.column("url").doUpdateSet(row))
        .execute()
    }
    if (!results.some((r) => r.preview)) return
    const message = await loadMessage(db, messageId)
    if (!message) return
    hub.send(await channelMemberIds(db, message.channelId), {
      type: "message.updated",
      workspaceId,
      message,
    })
  }

  return {
    hub,
    reads,
    track,
    unfurlLater: (workspaceId: string, messageId: string, urls: string[]) =>
      track(unfurl(workspaceId, messageId, urls)),
    get pendingJobs() {
      return jobs.size
    },
    // Waits for background work (at most `timeoutMs`), then writes pending read positions.
    async drain(timeoutMs = 3000) {
      clearInterval(sweeper)
      if (jobs.size) {
        await Promise.race([
          Promise.allSettled([...jobs]),
          new Promise((r) => setTimeout(r, timeoutMs).unref?.()),
        ])
      }
      await reads.flush()
    },
  }
}
