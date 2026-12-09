import webpush from "web-push"
import type { Config } from "../config"
import { type Db, now } from "../db"

// What the service worker shows (apps/web/public/sw.js): a notification that opens `url` and
// replaces any earlier one with the same `tag`.
export type PushPayload = { title: string; body: string; url: string; tag: string }

export type PushTarget = { endpoint: string; p256dh: string; auth: string }

export type Vapid = { subject: string; publicKey: string; privateKey: string }

// Sends one encrypted push to a browser's push service and returns its HTTP status.
export type Deliver = (target: PushTarget, payload: PushPayload, vapid: Vapid) => Promise<number>

// Pushes wait a day for an offline device, then are dropped.
const TTL_SECONDS = 24 * 60 * 60
const DELIVER_TIMEOUT_MS = 10_000

export const webPushDeliver: Deliver = async (target, payload, vapid) => {
  const request = webpush.generateRequestDetails(
    { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
    JSON.stringify(payload),
    { vapidDetails: vapid, TTL: TTL_SECONDS, urgency: "high" },
  )
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, String(value)]),
  )
  const res = await fetch(request.endpoint, {
    method: request.method,
    headers,
    body: new Uint8Array(request.body),
    // Endpoints are checked when registered (see schemas.ts); a redirect could lead elsewhere.
    redirect: "error",
    signal: AbortSignal.timeout(DELIVER_TIMEOUT_MS),
  })
  await res.body?.cancel()
  return res.status
}

// Apple refuses pushes whose VAPID subject is not an https: or mailto: address it can reach;
// a local http:// install only talks to the other push services, which accept any subject.
export const vapidSubject = (config: Config) =>
  config.publicUrl.startsWith("https://") ? config.publicUrl : "mailto:push@localhost"

// The key pair is made on first use and kept, since every subscription is tied to its public key.
async function loadVapid(db: Db, subject: string): Promise<Vapid> {
  const read = () =>
    db
      .selectFrom("vapidKeys")
      .select(["publicKey", "privateKey"])
      .where("id", "=", 1)
      .executeTakeFirst()
  let keys = await read()
  if (!keys) {
    const made = webpush.generateVAPIDKeys()
    await db
      .insertInto("vapidKeys")
      .values({ id: 1, ...made, createdAt: now() })
      .onConflict((oc) => oc.column("id").doNothing())
      .execute()
    keys = await read()
    if (!keys) throw new Error("VAPID keys missing after insert")
  }
  return { subject, ...keys }
}

const logError = (msg: string, extra: Record<string, unknown>) =>
  console.error(JSON.stringify({ level: "error", msg, ...extra }))

export type Notification = { userIds: string[]; payload: PushPayload }

// Web Push (ADR 0039): sends notifications to every browser the recipients turned them on in,
// in the background so a slow push service never holds a request. `drain` settles it on shutdown.
export type PushRuntime = ReturnType<typeof createPushRuntime>

export function createPushRuntime({
  db,
  config,
  deliver = webPushDeliver,
}: {
  db: Db
  config: Config
  deliver?: Deliver
}) {
  const jobs = new Set<Promise<unknown>>()
  let vapid: Promise<Vapid> | undefined
  const keys = () => {
    vapid ??= loadVapid(db, vapidSubject(config)).catch((err) => {
      vapid = undefined
      throw err
    })
    return vapid
  }

  // Delivers to one subscription; one the push service says is gone (404, 410) is forgotten.
  async function deliverTo(target: PushTarget & { id: string }, payload: PushPayload) {
    const status = await deliver(target, payload, await keys())
    if (status === 404 || status === 410) {
      await db.deleteFrom("pushSubscriptions").where("id", "=", target.id).execute()
    } else if (status >= 400) {
      logError("push rejected", { status, host: new URL(target.endpoint).host })
    }
    return status < 300
  }

  async function send({ userIds, payload }: Notification) {
    if (userIds.length === 0) return
    const targets = await db
      .selectFrom("pushSubscriptions")
      .select(["id", "endpoint", "p256dh", "auth"])
      .where("userId", "in", [...new Set(userIds)])
      .execute()
    await Promise.all(
      targets.map((t) =>
        deliverTo(t, payload).catch((err) =>
          logError("push failed", { host: new URL(t.endpoint).host, error: String(err) }),
        ),
      ),
    )
  }

  return {
    publicKey: async () => (await keys()).publicKey,
    // Builds a notification (it may need a few queries) and sends it in the background, so the
    // request never waits for push services.
    later(build: () => Promise<Notification | null>) {
      const job = build()
        .then((n) => (n ? send(n) : undefined))
        .catch((err) => logError("push job failed", { error: String(err) }))
      jobs.add(job)
      void job.finally(() => jobs.delete(job))
    },
    // Sends to one subscription now; true when the push service accepted it.
    async sendNow(target: PushTarget & { id: string }, payload: PushPayload) {
      return deliverTo(target, payload).catch(() => false)
    },
    get pendingJobs() {
      return jobs.size
    },
    // Waits for notifications still being sent, at most `timeoutMs`.
    async drain(timeoutMs = 3000) {
      if (jobs.size === 0) return
      await Promise.race([
        Promise.allSettled([...jobs]),
        new Promise((r) => setTimeout(r, timeoutMs).unref?.()),
      ])
    },
  }
}
