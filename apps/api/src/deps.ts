import type { AttemptLimiter } from "./auth/attempts"
import type { ChatRuntime } from "./chat/runtime"
import type { Config } from "./config"
import type { Db } from "./db"
import type { PushRuntime } from "./push/service"

// attempts is shared so sign-in and account-settings code checks draw on one budget per user.
export type Deps = {
  db: Db
  config: Config
  attempts: AttemptLimiter
  chat: ChatRuntime
  push: PushRuntime
}
