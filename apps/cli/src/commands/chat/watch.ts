import {
  CHAT_RESTART_CLOSE_CODE,
  type ChatChannel,
  type ChatMessage,
  type ChatServerEvent,
} from "@intesa/api/schemas"
import { z } from "zod"
import type { Http } from "../../client/http"
import { resolver } from "../../client/resolve"
import { CliError, usageError } from "../../output/errors"
import { type Ctx, defineCommand } from "../../registry/define"
import {
  chatLinks,
  conversationArg,
  findConversation,
  listConversations,
  messageBlock,
  peopleNames,
  type ShownMessage,
  titleOf,
} from "./shared"

// Waits after a dropped connection: doubling up to 30 s, and briefly after a server restart
// (close code 1012), when the new server is expected within seconds.
const backoffMs = (attempt: number, code: number) =>
  code === CHAT_RESTART_CLOSE_CODE
    ? 250 + Math.random() * 750
    : Math.min(30_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)

export const watch = defineCommand({
  name: "watch",
  summary: "Print new messages as they arrive",
  description:
    "Stay connected and print each new message in your conversations, or in one, as it\n" +
    "arrives; --edits also prints edited and deleted messages. --json prints one JSON object\n" +
    'per line (NDJSON): {"type":"message.created","conversation":"#general","message":{…}},\n' +
    "the message with its `url`. A dropped connection is retried, and messages sent meanwhile\n" +
    "are printed once it is back. Runs until Ctrl+C (exit 3), or until --limit messages.",
  args: [{ ...conversationArg, required: false }],
  flags: z.object({
    edits: z
      .boolean()
      .default(false)
      .meta({ description: "Also print edited and deleted messages" }),
    mine: z
      .boolean()
      .default(true)
      .meta({ description: "Include your own messages; --no-mine leaves them out" }),
    limit: z.number().optional().meta({
      short: "n",
      placeholder: "count",
      description: "Stop after printing this many new messages",
    }),
  }),
  context: ["workspace"],
  examples: [
    "intesa chat watch",
    "intesa chat watch general --edits",
    "intesa chat watch @mei@example.com --no-mine -n 1 --json",
  ],
  async run(ctx, { conversation: ref }, flags) {
    if (flags.limit !== undefined && (!Number.isInteger(flags.limit) || flags.limit < 1)) {
      throw usageError("--limit must be a whole number of at least 1")
    }
    const r = resolver(ctx)
    const [{ id: workspaceId }, me] = await Promise.all([r.workspace(), r.me()])
    const only = ref ? await findConversation(ctx, ref, { open: false }) : undefined
    const watcher = new Watcher(ctx, await ctx.http(), { ...flags, workspaceId, me: me.id, only })
    await watcher.run()
  },
})

type Options = {
  workspaceId: string
  me: string
  only?: ChatChannel
  edits: boolean
  mine: boolean
  limit?: number
}

class Watcher {
  // Per conversation: its title, and the newest seq printed (or there when watching began).
  private titles = new Map<string, string>()
  private seen = new Map<string, number>()
  private names = new Map<string, string>()
  private link: (m: ChatMessage) => ShownMessage = (m) => ({ ...m, url: "" })
  private printed = 0
  private stopped = false
  private socket: WebSocket | undefined
  // Events are handled one at a time and in order, though handling one may call the API.
  private queue: Promise<void> = Promise.resolve()
  private finish: () => void = () => {}
  private fail: (err: unknown) => void = () => {}

  constructor(
    private readonly ctx: Ctx,
    private readonly http: Http,
    private readonly opts: Options,
  ) {}

  async run() {
    const [links] = await Promise.all([chatLinks(this.ctx), this.refresh(), this.loadNames()])
    this.link = links.message
    // Only members are sent a conversation's messages.
    const { only } = this.opts
    if (only && !this.titles.has(only.id)) {
      throw usageError(
        `you are not in ${titleOf(only)}, so its messages are not sent to you`,
        `Join it with \`intesa channel join ${only.name}\`.`,
      )
    }
    // Ctrl+C: the socket says goodbye, then main exits 3 once every listener has run.
    const interrupted = () => this.stop()
    process.on("SIGINT", interrupted)
    try {
      await new Promise<void>((resolve, reject) => {
        this.finish = resolve
        this.fail = reject
        this.connect(0, true)
      })
    } finally {
      process.off("SIGINT", interrupted)
    }
  }

  private stop() {
    this.stopped = true
    this.socket?.close(1000)
    this.finish()
  }

  private abort(err: unknown) {
    this.stopped = true
    this.socket?.close(1000)
    this.fail(err)
  }

  private note(text: string) {
    if (!this.ctx.globals.quiet) this.ctx.stderr(text)
  }

  private connect(attempt: number, first: boolean) {
    if (this.stopped) return
    let open = false
    const ws = this.http.socket("/api/chat/ws")
    this.socket = ws
    ws.onmessage = (m) => {
      let event: ChatServerEvent
      try {
        event = JSON.parse(String(m.data))
      } catch {
        return
      }
      this.queue = this.queue
        .then(async () => {
          if (event.type !== "hello") return this.handle(event)
          open = true
          if (!first) await this.catchUp()
          const what = this.opts.only ? titleOf(this.opts.only) : "your conversations"
          this.note(
            first ? `Watching ${what}; press Ctrl+C to stop.\n` : `Reconnected to ${what}.\n`,
          )
        })
        .catch((err) => this.abort(err))
    }
    ws.onclose = (e) => {
      if (this.stopped) return
      const next = open ? 0 : attempt + 1
      const wait = backoffMs(next, e.code)
      // Never got in: a revoked token, or a server that is down. Asking the API tells which;
      // signed out ends the watch rather than retrying forever.
      ;(open ? Promise.resolve() : this.checkAccess()).then(() => {
        if (this.stopped) return
        this.note(
          `${open ? "Disconnected" : "Could not connect"}; retrying in ${Math.ceil(wait / 1000)} s.\n`,
        )
        setTimeout(() => this.connect(next, first && !open), wait)
      }, this.abort.bind(this))
    }
  }

  private async checkAccess() {
    try {
      await this.http.client.api.me.$get()
    } catch (err) {
      if (err instanceof CliError && err.exitCode === 4) throw err
    }
  }

  // The user's conversations: their titles, and where each stands when first seen.
  private async refresh() {
    const list = await listConversations(this.ctx)
    for (const c of list) {
      this.titles.set(c.id, titleOf(c))
      if (!this.seen.has(c.id)) this.seen.set(c.id, c.lastSeq)
    }
    return list
  }

  private async loadNames() {
    this.names = await peopleNames(this.ctx)
  }

  // After a reconnect: what was sent while the socket was down.
  private async catchUp() {
    for (const c of await this.refresh()) {
      let after = this.seen.get(c.id) ?? c.lastSeq
      while (this.watching(c.id) && after < c.lastSeq && !this.stopped) {
        const res = await this.http.client.api.chat.channels[":channelId"].messages.$get({
          param: { channelId: c.id },
          query: { after: String(after), limit: "100" },
        })
        const { messages, hasNewer } = await res.json()
        for (const m of messages) await this.created(m)
        const last = messages.at(-1)
        if (!hasNewer || !last) break
        after = last.seq
      }
    }
  }

  private watching(channelId: string) {
    return !this.opts.only || this.opts.only.id === channelId
  }

  private async title(channelId: string) {
    if (!this.titles.has(channelId)) await this.refresh()
    return this.titles.get(channelId) ?? "a conversation"
  }

  private async handle(event: ChatServerEvent) {
    if (!("workspaceId" in event) || event.workspaceId !== this.opts.workspaceId) return
    if (event.type === "message.created") return this.created(event.message)
    if (!this.opts.edits) return
    if (event.type === "message.updated") {
      const m = event.message
      if (this.watching(m.channelId) && this.wanted(m)) await this.print(event.type, m)
    } else if (event.type === "message.deleted" && this.watching(event.channelId)) {
      const conversation = await this.title(event.channelId)
      const { type, channelId, messageId } = event
      this.write(
        { type, conversation, channelId, messageId },
        `${conversation}  message ${messageId} was deleted\n\n`,
      )
    }
  }

  private wanted(m: ChatMessage) {
    return this.opts.mine || m.author.id !== this.opts.me
  }

  // Printed once, though the socket and a catch-up after reconnecting may both bring it.
  private async created(m: ChatMessage) {
    if (!this.watching(m.channelId) || m.seq <= (this.seen.get(m.channelId) ?? 0)) return
    this.seen.set(m.channelId, m.seq)
    if (!this.wanted(m)) return
    await this.print("message.created", m)
    this.printed++
    if (this.opts.limit !== undefined && this.printed >= this.opts.limit) this.stop()
  }

  private async print(type: "message.created" | "message.updated", m: ChatMessage) {
    const conversation = await this.title(m.channelId)
    // Someone mentioned may have joined the workspace since the names were loaded.
    if (m.mentions.some((id) => !this.names.has(id))) await this.loadNames()
    this.names.set(m.author.id, m.author.name)
    const where = this.opts.only ? undefined : conversation
    this.write(
      { type, conversation, message: this.link(m) },
      `${messageBlock(this.ctx, m, { names: this.names, where })}\n`,
    )
  }

  private write(json: unknown, text: string) {
    if (this.stopped) return
    this.ctx.stdout(this.ctx.globals.json ? `${JSON.stringify(json)}\n` : text)
  }
}
