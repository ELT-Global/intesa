import { Hono } from "hono"
import { csrf } from "hono/csrf"
import { createMiddleware } from "hono/factory"
import { sql } from "kysely"
import { version } from "../package.json"
import { createAttemptLimiter, LOCKOUT_MS, MAX_CODE_ATTEMPTS } from "./auth/attempts"
import { bearerToken } from "./auth/tokens"
import { type ChatRuntime, createChatRuntime } from "./chat/runtime"
import type { Config } from "./config"
import type { Db } from "./db"
import { webhookRoutes } from "./github/webhook"
import { compressJson } from "./lib/compress-json"
import { ApiError, onError } from "./lib/errors"
import { requestLog } from "./lib/request-log"
import { createPushRuntime, type PushRuntime } from "./push/service"
import { authRoutes } from "./routes/auth"
import { bugRoutes, projectBugRoutes, workspaceBugRoutes } from "./routes/bugs"
import { chatRoutes, workspaceChatRoutes } from "./routes/chat"
import { fieldRoutes, projectFieldRoutes } from "./routes/custom-fields"
import { deviceRoutes } from "./routes/device"
import { workspaceGithubRoutes } from "./routes/github"
import { homeRoutes } from "./routes/home"
import { interviewRoutes, sharedResumeRoutes, workspaceInterviewRoutes } from "./routes/interviews"
import { meRoutes } from "./routes/me"
import { memberRoutes } from "./routes/members"
import { projectRoutes, workspaceProjectRoutes } from "./routes/projects"
import { pushRoutes } from "./routes/push"
import { searchRoutes } from "./routes/search"
import { storageRoutes } from "./routes/storage"
import { tagRoutes, workspaceTagRoutes } from "./routes/tags"
import { taskRoutes } from "./routes/tasks"
import { tokenRoutes } from "./routes/tokens"
import { userRoutes } from "./routes/users"
import { workspaceRoutes } from "./routes/workspaces"
import { serveSpa } from "./static"

export type AppDeps = {
  db: Db
  config: Config
  // When set, the built SPA is served from this directory.
  webDist?: string
  // Sockets, buffered read positions and background jobs; the server drains it on shutdown.
  chat?: ChatRuntime
  // Web Push notifications being sent; also drained on shutdown.
  push?: PushRuntime
}

export function createApp({
  db,
  config,
  webDist,
  chat = createChatRuntime({ db }),
  push = createPushRuntime({ db, config }),
}: AppDeps) {
  const deps = {
    db,
    config,
    attempts: createAttemptLimiter(MAX_CODE_ATTEMPTS, LOCKOUT_MS),
    chat,
    push,
  }
  const api = new Hono()
    .get("/health", async (c) => {
      // Touches the database so an orchestrator health check notices a lost connection.
      await sql`select 1`.execute(db)
      // The CLI compares this with its own version to warn about a mismatch.
      return c.json({ ok: true as const, version })
    })
    .route("/auth", authRoutes(deps))
    .route("/auth/device", deviceRoutes(deps))
    // Before /me so its handlers run ahead of the /me guard (see tokenRoutes).
    .route("/me/tokens", tokenRoutes(deps))
    .route("/me/push", pushRoutes(deps))
    .route("/me", meRoutes(deps))
    .route("/users", userRoutes(deps))
    .route("/workspaces", workspaceRoutes(deps))
    .route("/workspaces", workspaceProjectRoutes(deps))
    .route("/workspaces", memberRoutes(deps))
    .route("/workspaces", homeRoutes(deps))
    .route("/workspaces", workspaceTagRoutes(deps))
    .route("/workspaces", searchRoutes(deps))
    .route("/workspaces", workspaceGithubRoutes(deps))
    .route("/workspaces", workspaceBugRoutes(deps))
    .route("/workspaces", workspaceInterviewRoutes(deps))
    .route("/workspaces", workspaceChatRoutes(deps))
    .route("/projects", projectRoutes(deps))
    .route("/projects", projectFieldRoutes(deps))
    .route("/projects", projectBugRoutes(deps))
    .route("/bugs", bugRoutes(deps))
    .route("/interviews", interviewRoutes(deps))
    .route("/chat", chatRoutes(deps))
    // Shareable links: no session, the token in the path is the permission.
    .route("/shared", sharedResumeRoutes(deps))
    .route("/custom-fields", fieldRoutes(deps))
    .route("/tags", tagRoutes(deps))
    .route("/tasks", taskRoutes(deps))
    .route("/storage", storageRoutes(deps))
    // Signed by GitHub instead of a session; see github/webhook.ts.
    .route("/webhooks", webhookRoutes(deps))

  // Unknown API paths must not fall through to the SPA shell.
  api.all("*", () => {
    throw new ApiError("NOT_FOUND", "Not found")
  })

  // Refuses writes that a cross-site page can send with the session cookie (forms, and
  // body-less or multipart requests), unless the browser says they came from the app itself.
  // Bearer requests carry no ambient credentials, and the CLI sends neither header. Webhooks
  // are signed instead, and GitHub posts a form unless told to send JSON.
  const crossSite = csrf({ origin: config.publicUrl })
  const noCrossSiteWrites = createMiddleware((c, next) =>
    bearerToken(c) === undefined && !c.req.path.startsWith("/api/webhooks/")
      ? crossSite(c, next)
      : next(),
  )

  const app = new Hono()
    .use(requestLog)
    .use("/api/*", compressJson)
    .use("/api/*", noCrossSiteWrites)
    .route("/api", api)
  app.onError(onError)

  if (webDist) serveSpa(app, webDist)
  return app
}

export type AppType = ReturnType<typeof createApp>
