import { resolve } from "node:path"
import { createApp } from "./app"
import { createChatRuntime } from "./chat/runtime"
import { chatWebSocket } from "./chat/socket"
import { configFromEnv, optionalEnv } from "./config"
import { createDb, migrate } from "./db"
import { createPushRuntime } from "./push/service"
import { shutdown } from "./shutdown"

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level: "info", time: new Date().toISOString(), msg, ...extra }))

const port = Number(optionalEnv(process.env, "PORT") ?? 3000)
const webDist =
  optionalEnv(process.env, "WEB_DIST") ?? resolve(import.meta.dir, "../../web/dist/client")

// Without DATABASE_URL the database lives in <repo root>/data, whatever directory the
// process was started from. An explicit relative DATABASE_URL is relative to the cwd.
const defaultDatabase = resolve(import.meta.dir, "../../../data/intesa.db")

const config = configFromEnv(process.env)
const db = await createDb(optionalEnv(process.env, "DATABASE_URL") ?? defaultDatabase)
await migrate(db)

const chat = createChatRuntime({ db })
const push = createPushRuntime({ db, config })
// In dev the Vite server serves the web app, so static hosting is production-only.
const serveWeb = config.nodeEnv !== "development"
const app = createApp({ db, config, chat, push, webDist: serveWeb ? webDist : undefined })

let stopping = false
const server = Bun.serve({
  port,
  fetch(req, server) {
    // While stopping, tell the orchestrator's health check so it routes to the new process.
    if (stopping && new URL(req.url).pathname === "/api/health") {
      return Response.json({ ok: false, stopping: true }, { status: 503 })
    }
    return app.fetch(req, server)
  },
  websocket: chatWebSocket(db, chat),
})
log("server started", { port: server.port, env: config.nodeEnv })

const stop = async (signal: string) => {
  if (stopping) return
  stopping = true
  log("server stopping", { signal })
  // Never hang a deploy on a stuck connection (under the 10 s Docker stop grace period).
  const force = setTimeout(() => {
    log("shutdown timed out")
    process.exit(1)
  }, 8_000)
  await shutdown({ server, chat, push, db, log })
  clearTimeout(force)
  process.exit(0)
}
process.on("SIGINT", () => void stop("SIGINT"))
process.on("SIGTERM", () => void stop("SIGTERM"))
