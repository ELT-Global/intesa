import { afterEach, describe, expect, test } from "bun:test"
import type { Server } from "bun"
import { type ChatServerEvent, mentionToken } from "../src/chat/schemas"
import { chatWebSocket } from "../src/chat/socket"
import { shutdown } from "../src/shutdown"
import { addMember, createTestApp, setupProject, signIn, type TestApp, userId } from "./helpers"

// Chat sockets need a real server: app.request() cannot upgrade.
const servers: Server<unknown>[] = []
afterEach(() => {
  for (const s of servers.splice(0)) void s.stop(true)
})

function serve(t: TestApp) {
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => t.app.fetch(req, srv),
    websocket: chatWebSocket(t.db, t.chat),
  })
  servers.push(server as Server<unknown>)
  return server
}

type Socket = {
  ws: WebSocket
  events: ChatServerEvent[]
  // Resolves with the first event (already received or still to come) matching the predicate.
  next: <T extends ChatServerEvent["type"]>(
    type: T,
    match?: (e: Extract<ChatServerEvent, { type: T }>) => boolean,
  ) => Promise<Extract<ChatServerEvent, { type: T }>>
  closed: Promise<CloseEvent>
}

async function connect(
  server: { port?: number },
  cookie: string,
  headers: Record<string, string> = {},
): Promise<Socket> {
  const ws = new WebSocket(`ws://localhost:${server.port}/api/chat/ws`, {
    headers: { cookie, origin: `http://localhost:${server.port}`, ...headers },
  } as unknown as string[])
  const events: ChatServerEvent[] = []
  const waiters: { test: (e: ChatServerEvent) => boolean; resolve: (e: never) => void }[] = []
  ws.onmessage = (m) => {
    const event = JSON.parse(String(m.data)) as ChatServerEvent
    events.push(event)
    for (const w of [...waiters]) {
      if (w.test(event)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(event as never)
      }
    }
  }
  const closed = new Promise<CloseEvent>((resolve) => {
    ws.onclose = resolve
  })
  const socket: Socket = {
    ws,
    events,
    closed,
    next: (type, match = () => true) => {
      const test = (e: ChatServerEvent) => e.type === type && match(e as never)
      const seen = events.find(test)
      if (seen) return Promise.resolve(seen as never)
      return new Promise((resolve, reject) => {
        waiters.push({ test, resolve })
        setTimeout(() => reject(new Error(`no ${type} event`)), 2000)
      })
    },
  }
  await socket.next("hello")
  return socket
}

async function setup() {
  const t = await createTestApp()
  const { owner, workspaceId } = await setupProject(t, "owner@example.com")
  const ana = await signIn(t.app, "ana@example.com", "Ana")
  const ben = await signIn(t.app, "ben@example.com", "Ben")
  const anaId = await addMember(t, workspaceId, "ana@example.com")
  const benId = await addMember(t, workspaceId, "ben@example.com")
  const channel = (
    await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
      name: "room",
      visibility: "private",
      memberIds: [benId],
    })
  ).body.channel as { id: string }
  return { t, owner, ana, ben, anaId, benId, workspaceId, channel, server: serve(t) }
}

describe("chat socket", () => {
  test("refuses unauthenticated and cross-site upgrades", async () => {
    const { t, ana } = await setup()
    const server = serve(t)
    const url = `http://localhost:${server.port}/api/chat/ws`
    const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13" }
    const key = { "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" }
    expect((await fetch(url, { headers: { ...upgrade, ...key } })).status).toBe(401)
    const crossSite = await fetch(url, {
      headers: { ...upgrade, ...key, cookie: ana.cookie, origin: "https://evil.example" },
    })
    expect(crossSite.status).toBe(403)
  })

  test("delivers messages to the channel's members only, and says who is online", async () => {
    const { t, owner, ana, ben, anaId, benId, channel, server } = await setup()
    const anaSocket = await connect(server, ana.cookie)
    const ownerSocket = await connect(server, owner.cookie)
    const presence = anaSocket.next("presence", (e) => e.userId === benId && e.online)
    const benSocket = await connect(server, ben.cookie)
    await presence
    const hello = benSocket.events[0]
    const ownerId = await userId(t, "owner@example.com")
    expect(hello?.type === "hello" && hello.online.sort()).toEqual([anaId, benId, ownerId].sort())

    await ana.call("POST", `/api/chat/channels/${channel.id}/messages`, {
      body: `hi ${mentionToken(benId)}`,
    })
    const got = await benSocket.next("message.created")
    expect(got.message).toMatchObject({ body: `hi ${mentionToken(benId)}`, mentions: [benId] })
    await anaSocket.next("message.created")

    // Typing goes to the others in the channel.
    anaSocket.ws.send(JSON.stringify({ type: "typing", channelId: channel.id }))
    expect(await benSocket.next("typing")).toMatchObject({ channelId: channel.id, userId: anaId })

    // The owner is not in the private channel and heard none of it.
    await new Promise((r) => setTimeout(r, 50))
    expect(ownerSocket.events.map((e) => e.type)).toEqual(
      expect.not.arrayContaining(["message.created", "typing"]),
    )

    const offline = anaSocket.next("presence", (e) => e.userId === benId && !e.online)
    benSocket.ws.close()
    await offline
  })

  test("a tab says when it is visible and focused, which holds back push notifications", async () => {
    const { t, ben, benId, workspaceId, server } = await setup()
    const tab = await connect(server, ben.cookie)
    const attention = async (shown: string | null) => {
      tab.ws.send(JSON.stringify({ type: "attention", workspaceId: shown }))
      // A ping's pong comes back after the attention event was handled.
      tab.ws.send(JSON.stringify({ type: "ping" }))
      tab.events.length = 0
      await tab.next("pong")
    }
    const attentive = () => t.chat.hub.isAttentive(benId, workspaceId)
    expect(attentive()).toBe(false)
    await attention(workspaceId)
    expect(attentive()).toBe(true)
    // Looking at another workspace does not count for this one.
    expect(t.chat.hub.isAttentive(benId, "other-workspace")).toBe(false)
    await attention(null)
    expect(attentive()).toBe(false)
    await attention(workspaceId)
    // Closing the tab forgets it.
    tab.ws.close()
    await tab.closed
    await new Promise((r) => setTimeout(r, 20))
    expect(attentive()).toBe(false)
  })

  test("a read in one tab reaches the user's other tabs", async () => {
    const { ana, ben, channel, server } = await setup()
    await ana.call("POST", `/api/chat/channels/${channel.id}/messages`, { body: "x" })
    const tab1 = await connect(server, ben.cookie)
    const tab2 = await connect(server, ben.cookie)
    await ben.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 1 })
    expect(await tab1.next("read")).toMatchObject({ channelId: channel.id, seq: 1 })
    expect(await tab2.next("read")).toMatchObject({ channelId: channel.id, seq: 1 })
  })

  test("pins and removed files reach the members as message updates", async () => {
    const { ana, ben, channel, server } = await setup()
    const sent = await ana.call("POST", `/api/chat/channels/${channel.id}/messages`, { body: "x" })
    const benSocket = await connect(server, ben.cookie)
    await ana.call("PUT", `/api/chat/messages/${sent.body.message.id}/pin`)
    expect(await benSocket.next("message.updated")).toMatchObject({
      message: { id: sent.body.message.id, pinned: { by: { name: "Ana" } } },
    })
    // The pin count changed.
    expect(await benSocket.next("channel.updated")).toMatchObject({ channelId: channel.id })

    const form = new FormData()
    form.set("file", new File(["a"], "a.txt"))
    const up = await ben.request(`/api/chat/channels/${channel.id}/attachments`, {
      method: "POST",
      body: form,
    })
    const { attachment } = (await up.json()) as { attachment: { id: string; url: string } }
    const created = await ben.call("POST", `/api/chat/channels/${channel.id}/messages`, {
      body: "",
      attachmentIds: [attachment.id],
    })
    await ben.call("DELETE", attachment.url)
    expect(await benSocket.next("message.deleted")).toMatchObject({
      channelId: channel.id,
      messageId: created.body.message.id,
    })
  })

  test("removal from a channel is pushed to the removed person", async () => {
    const { ana, ben, benId, channel, server } = await setup()
    const benSocket = await connect(server, ben.cookie)
    const anaSocket = await connect(server, ana.cookie)
    await ana.call("DELETE", `/api/chat/channels/${channel.id}/members/${benId}`)
    expect(await benSocket.next("channel.removed")).toMatchObject({ channelId: channel.id })
    expect(await anaSocket.next("channel.updated")).toMatchObject({ channelId: channel.id })
  })

  test("shutdown closes sockets as a service restart and saves buffered reads", async () => {
    const { t, ana, ben, benId, channel, server } = await setup()
    await ana.call("POST", `/api/chat/channels/${channel.id}/messages`, { body: "x" })
    const socket = await connect(server, ben.cookie)
    await ben.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 1 })
    expect(t.chat.reads.size).toBe(1)

    const logs: string[] = []
    let stopped = false
    // The database is closed by shutdown, so read the position back through a spy first.
    const flushed = t.chat.reads.flush.bind(t.chat.reads)
    let flushedAfterStop = false
    t.chat.reads.flush = async () => {
      flushedAfterStop = stopped
      await flushed()
      const row = await t.db
        .selectFrom("chatMembers")
        .select("lastReadSeq")
        .where("channelId", "=", channel.id)
        .where("userId", "=", benId)
        .executeTakeFirstOrThrow()
      logs.push(`read ${row.lastReadSeq}`)
    }
    await shutdown({
      server: {
        stop: async () => {
          await server.stop()
          stopped = true
        },
      },
      chat: t.chat,
      push: t.push,
      // Postgres test runs share one pool between test files, so record the close instead.
      db: new Proxy(t.db, {
        get(target, prop) {
          if (prop === "destroy") return async () => logs.push("database closed")
          const value = Reflect.get(target, prop, target)
          return typeof value === "function" ? value.bind(target) : value
        },
      }),
      log: (msg) => logs.push(msg),
    })
    const closed = await socket.closed
    expect(closed.code).toBe(1012)
    expect(flushedAfterStop).toBe(true)
    expect(logs).toEqual(["read 1", "database closed", "shutdown complete"])
  })
})
