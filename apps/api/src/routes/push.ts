import { Hono } from "hono"
import { createMiddleware } from "hono/factory"
import { type AppEnv, requireUser } from "../auth/middleware"
import { newId, now } from "../db"
import type { Deps } from "../deps"
import { ApiError } from "../lib/errors"
import { validate } from "../lib/validate"
import { endpointBody, subscriptionBody } from "../push/schemas"

// Push subscriptions belong to browsers, so tokens (the CLI, scripts) cannot manage them.
const browserOnly = createMiddleware<{
  Variables: AppEnv["Variables"] & { tokenHash: string }
}>(async (c, next) => {
  const session = c.var.session
  if (session.kind !== "cookie") {
    throw new ApiError("FORBIDDEN", "Notifications are turned on in the web app")
  }
  c.set("tokenHash", session.tokenHash)
  await next()
})

// This browser's push subscription for the signed-in user (ADR 0039).
export function pushRoutes({ db, push }: Deps) {
  return (
    new Hono<AppEnv>()
      .use(requireUser(db))
      .use(browserOnly)
      // The key the browser subscribes with (applicationServerKey).
      .get("/", async (c) => c.json({ publicKey: await push.publicKey() }))
      // Saves the subscription, or moves it to the caller: one browser, one person at a time.
      // It is tied to this session, so signing out or the session expiring removes it.
      .put("/subscription", validate("json", subscriptionBody), async (c) => {
        const { endpoint, keys } = c.req.valid("json")
        const ts = now()
        const set = {
          userId: c.var.user.id,
          sessionTokenHash: c.var.tokenHash,
          p256dh: keys.p256dh,
          auth: keys.auth,
          updatedAt: ts,
        }
        await db
          .insertInto("pushSubscriptions")
          .values({ id: newId(), endpoint, ...set, createdAt: ts })
          .onConflict((oc) => oc.column("endpoint").doUpdateSet(set))
          .execute()
        return c.body(null, 204)
      })
      .delete("/subscription", validate("json", endpointBody), async (c) => {
        await db
          .deleteFrom("pushSubscriptions")
          .where("endpoint", "=", c.req.valid("json").endpoint)
          .where("userId", "=", c.var.user.id)
          .execute()
        return c.body(null, 204)
      })
      // Sends a test notification to this browser only.
      .post("/test", validate("json", endpointBody), async (c) => {
        const target = await db
          .selectFrom("pushSubscriptions")
          .select(["id", "endpoint", "p256dh", "auth"])
          .where("endpoint", "=", c.req.valid("json").endpoint)
          .where("userId", "=", c.var.user.id)
          .executeTakeFirst()
        if (!target) throw new ApiError("NOT_FOUND", "Notifications are not on in this browser")
        const delivered = await push.sendNow(target, {
          title: "Notifications are on",
          body: "Intesa will tell you about direct messages, mentions and tasks assigned to you.",
          url: "/settings",
          tag: "test",
        })
        return c.json({ delivered })
      })
  )
}
