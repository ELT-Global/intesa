import { describe, expect, test } from "bun:test"
import { mentionToken } from "../src/chat/schemas"
import {
  addMember,
  type Client,
  createTestApp,
  setupProject,
  signIn,
  type TestApp,
  userId,
} from "./helpers"

// An owner (who created the workspace) and two members, all signed in.
async function team(t: TestApp) {
  const { owner, workspaceId, project } = await setupProject(t, "owner@example.com")
  const ana = await signIn(t.app, "ana@example.com", "Ana")
  const ben = await signIn(t.app, "ben@example.com", "Ben")
  const anaId = await addMember(t, workspaceId, "ana@example.com")
  const benId = await addMember(t, workspaceId, "ben@example.com")
  const ownerId = await userId(t, "owner@example.com")
  return { owner, ana, ben, ownerId, anaId, benId, workspaceId, project }
}

const createChannel = async (
  client: Client,
  workspaceId: string,
  body: Record<string, unknown>,
) => {
  const res = await client.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, body)
  expect(res.status).toBe(201)
  return res.body.channel as { id: string; name: string }
}

const send = (client: Client, channelId: string, body: string, clientId?: string) =>
  client.call("POST", `/api/chat/channels/${channelId}/messages`, { body, clientId })

const conversations = async (client: Client, workspaceId: string) => {
  const res = await client.call("GET", `/api/workspaces/${workspaceId}/chat`)
  expect(res.status).toBe(200)
  return res.body.conversations as {
    id: string
    kind: string
    name: string | null
    unread: number
    mentions: number
    lastReadSeq: number
    lastMessage: { body: string } | null
    otherUser: { id: string } | null
  }[]
}

describe("channels", () => {
  test("creating one normalises the name, adds the creator and lists it", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "  #Design Review ",
      visibility: "public",
      description: "Crits",
    })
    expect(channel).toMatchObject({
      name: "design-review",
      kind: "channel",
      visibility: "public",
      description: "Crits",
      memberCount: 1,
    })
    expect((await conversations(ana, workspaceId)).map((c) => c.name)).toEqual(["design-review"])

    const again = await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
      name: "design-review",
      visibility: "private",
    })
    expect(again.status).toBe(409)
    const bad = await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
      name: "no/slashes",
      visibility: "public",
    })
    expect(bad.status).toBe(400)
  })

  test("public channels are open to the workspace: browse, read, join, then post", async () => {
    const t = await createTestApp()
    const { ana, ben, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "general", visibility: "public" })
    expect((await send(ana, channel.id, "hello")).status).toBe(201)

    const browse = await ben.call("GET", `/api/workspaces/${workspaceId}/chat/channels`)
    expect(browse.body.channels).toMatchObject([{ id: channel.id, joined: false }])
    const read = await ben.call("GET", `/api/chat/channels/${channel.id}/messages`)
    expect(read.body.messages.map((m: { body: string }) => m.body)).toEqual(["hello"])
    expect((await send(ben, channel.id, "hi")).status).toBe(403)

    expect((await ben.call("POST", `/api/chat/channels/${channel.id}/join`)).status).toBe(200)
    expect((await send(ben, channel.id, "hi")).status).toBe(201)
    const detail = await ben.call("GET", `/api/chat/channels/${channel.id}`)
    expect(detail.body).toMatchObject({ joined: true, canManage: false })
    expect(detail.body.members.map((m: { name: string }) => m.name)).toEqual(["Ana", "Ben"])
  })

  test("private channels are invisible to outsiders and invite-only, by any member", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, benId, ownerId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "secret",
      visibility: "private",
    })

    const browse = await ben.call("GET", `/api/workspaces/${workspaceId}/chat/channels`)
    expect(browse.body.channels).toEqual([])
    for (const [method, path] of [
      ["GET", `/api/chat/channels/${channel.id}`],
      ["GET", `/api/chat/channels/${channel.id}/messages`],
      ["POST", `/api/chat/channels/${channel.id}/join`],
    ] as const) {
      expect((await ben.call(method, path)).status).toBe(404)
    }
    expect((await ben.call("GET", `/api/workspaces/${workspaceId}/chat/search?q=x`)).status).toBe(
      200,
    )

    // Ana invites Ben; Ben (not the creator) invites the owner.
    const invite = await ana.call("POST", `/api/chat/channels/${channel.id}/members`, {
      userIds: [benId],
    })
    expect(invite.status).toBe(200)
    expect(
      (await ben.call("POST", `/api/chat/channels/${channel.id}/members`, { userIds: [ownerId] }))
        .status,
    ).toBe(200)
    expect((await conversations(owner, workspaceId)).map((c) => c.id)).toEqual([channel.id])
    expect((await send(ben, channel.id, "in")).status).toBe(201)
  })

  test("only members of the workspace can be invited", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    await signIn(t.app, "stranger@example.com")
    const strangerId = await userId(t, "stranger@example.com")
    const channel = await createChannel(ana, workspaceId, { name: "x", visibility: "private" })
    const res = await ana.call("POST", `/api/chat/channels/${channel.id}/members`, {
      userIds: [strangerId],
    })
    expect(res.status).toBe(400)
  })

  test("only the creator or a workspace owner can manage or delete a channel", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, anaId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "team",
      visibility: "public",
    })
    await ben.call("POST", `/api/chat/channels/${channel.id}/join`)

    expect(
      (await ben.call("PATCH", `/api/chat/channels/${channel.id}`, { name: "x" })).status,
    ).toBe(403)
    expect((await ben.call("DELETE", `/api/chat/channels/${channel.id}`)).status).toBe(403)
    expect(
      (await ben.call("DELETE", `/api/chat/channels/${channel.id}/members/${anaId}`)).status,
    ).toBe(403)

    const renamed = await ana.call("PATCH", `/api/chat/channels/${channel.id}`, {
      name: "Core Team",
      visibility: "private",
      description: "Us",
    })
    expect(renamed.body.channel).toMatchObject({
      name: "core-team",
      visibility: "private",
      description: "Us",
    })

    // The owner is not in the channel; it is private now, so they cannot see it to delete it.
    expect((await owner.call("DELETE", `/api/chat/channels/${channel.id}`)).status).toBe(404)
    await ana.call("PATCH", `/api/chat/channels/${channel.id}`, { visibility: "public" })
    expect((await owner.call("DELETE", `/api/chat/channels/${channel.id}`)).status).toBe(204)
    expect(await conversations(ana, workspaceId)).toEqual([])
  })

  test("the creator deletes their channel; leaving the last seat of a private one deletes it", async () => {
    const t = await createTestApp()
    const { ana, ben, workspaceId } = await team(t)
    const pub = await createChannel(ana, workspaceId, { name: "pub", visibility: "public" })
    expect((await ana.call("DELETE", `/api/chat/channels/${pub.id}`)).status).toBe(204)
    expect((await ana.call("GET", `/api/chat/channels/${pub.id}`)).status).toBe(404)

    const priv = await createChannel(ana, workspaceId, { name: "priv", visibility: "private" })
    expect((await ana.call("POST", `/api/chat/channels/${priv.id}/leave`)).status).toBe(204)
    expect(await t.db.selectFrom("chatChannels").select("id").execute()).toEqual([])

    // A public channel stays when everyone has left; anyone can join again.
    const open = await createChannel(ana, workspaceId, { name: "open", visibility: "public" })
    await ana.call("POST", `/api/chat/channels/${open.id}/leave`)
    expect((await ben.call("POST", `/api/chat/channels/${open.id}/join`)).status).toBe(200)
  })

  test("people outside the workspace get NOT_FOUND for everything", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const outsider = await signIn(t.app, "out@example.com")
    const channel = await createChannel(ana, workspaceId, { name: "pub", visibility: "public" })
    const { body } = await send(ana, channel.id, "hi")
    for (const [method, path] of [
      ["GET", `/api/workspaces/${workspaceId}/chat`],
      ["GET", `/api/workspaces/${workspaceId}/chat/channels`],
      ["GET", `/api/workspaces/${workspaceId}/chat/search?q=hi`],
      ["GET", `/api/chat/channels/${channel.id}`],
      ["GET", `/api/chat/channels/${channel.id}/messages`],
      ["POST", `/api/chat/channels/${channel.id}/join`],
      ["DELETE", `/api/chat/messages/${body.message.id}`],
    ] as const) {
      expect([method, path, (await outsider.call(method, path)).status]).toEqual([
        method,
        path,
        404,
      ])
    }
  })

  test("someone removed from the workspace leaves its channels but direct history stays", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, benId, workspaceId } = await team(t)
    const priv = await createChannel(ben, workspaceId, { name: "bens", visibility: "private" })
    const pub = await createChannel(ana, workspaceId, {
      name: "all",
      visibility: "public",
      memberIds: [benId],
    })
    const dm = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel
    await send(ana, dm.id, "before")

    const members = await owner.call("GET", `/api/workspaces/${workspaceId}/members`)
    const benMember = members.body.members.find((m: { userId: string }) => m.userId === benId)
    expect(
      (await owner.call("DELETE", `/api/workspaces/${workspaceId}/members/${benMember.id}`)).status,
    ).toBe(204)

    // Ben's private channel had only Ben, so it is gone; he is out of the public one.
    expect((await ana.call("GET", `/api/chat/channels/${priv.id}`)).status).toBe(404)
    const all = await ana.call("GET", `/api/chat/channels/${pub.id}`)
    expect(all.body.channel.memberCount).toBe(1)
    // Ana still has the conversation, but cannot write to someone who left.
    const mine = await conversations(ana, workspaceId)
    expect(mine.find((c) => c.id === dm.id)?.lastMessage?.body).toBe("before")
    expect((await send(ana, dm.id, "after")).status).toBe(403)
  })
})

describe("direct messages", () => {
  test("opening one twice returns the same conversation, from either side", async () => {
    const t = await createTestApp()
    const { ana, ben, anaId, benId, workspaceId } = await team(t)
    const first = await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, {
      userId: benId,
    })
    expect(first.status).toBe(201)
    expect(first.body.channel).toMatchObject({
      kind: "direct",
      name: null,
      memberCount: 2,
      otherUser: { id: benId, name: "Ben" },
    })
    const second = await ben.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, {
      userId: anaId,
    })
    expect(second.status).toBe(200)
    expect(second.body.channel.id).toBe(first.body.channel.id)
    expect(second.body.channel.otherUser.id).toBe(anaId)
    // Direct conversations are not channels: no joining, leaving or inviting.
    const id = first.body.channel.id
    expect((await ana.call("POST", `/api/chat/channels/${id}/leave`)).status).toBe(400)
    expect(
      (await ana.call("POST", `/api/chat/channels/${id}/members`, { userIds: [anaId] })).status,
    ).toBe(400)
    expect((await ana.call("DELETE", `/api/chat/channels/${id}`)).status).toBe(403)
  })

  test("notes to self, and nobody else can open a pair's conversation", async () => {
    const t = await createTestApp()
    const { owner, ana, anaId, benId, workspaceId } = await team(t)
    const self = await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, {
      userId: anaId,
    })
    expect(self.body.channel).toMatchObject({ memberCount: 1, otherUser: { id: anaId } })
    expect((await send(ana, self.body.channel.id, "remember")).status).toBe(201)

    const pair = await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, {
      userId: benId,
    })
    expect((await owner.call("GET", `/api/chat/channels/${pair.body.channel.id}`)).status).toBe(404)
    const outsider = await signIn(t.app, "x@example.com")
    const outsiderId = await userId(t, "x@example.com")
    expect(
      (await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: outsiderId }))
        .status,
    ).toBe(404)
    expect(
      (await outsider.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: anaId }))
        .status,
    ).toBe(404)
  })
})

describe("messages", () => {
  test("are numbered per channel and paged before, after and around a seq", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "log", visibility: "public" })
    for (let i = 1; i <= 7; i++) await send(ana, channel.id, `m${i}`)
    const page = (query: string) =>
      ana.call("GET", `/api/chat/channels/${channel.id}/messages?${query}`).then((r) => ({
        bodies: r.body.messages.map((m: { body: string }) => m.body),
        hasOlder: r.body.hasOlder,
        hasNewer: r.body.hasNewer,
      }))

    expect(await page("limit=3")).toEqual({
      bodies: ["m5", "m6", "m7"],
      hasOlder: true,
      hasNewer: false,
    })
    expect(await page("limit=3&before=5")).toEqual({
      bodies: ["m2", "m3", "m4"],
      hasOlder: true,
      hasNewer: true,
    })
    expect(await page("limit=3&before=2")).toEqual({
      bodies: ["m1"],
      hasOlder: false,
      hasNewer: true,
    })
    expect(await page("limit=3&after=5")).toEqual({
      bodies: ["m6", "m7"],
      hasOlder: true,
      hasNewer: false,
    })
    expect(await page("limit=4&around=4")).toEqual({
      bodies: ["m3", "m4", "m5", "m6"],
      hasOlder: true,
      hasNewer: true,
    })
  })

  test("a retried send with the same clientId posts once", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "x", visibility: "public" })
    const first = await send(ana, channel.id, "once", "client-1")
    const again = await send(ana, channel.id, "once", "client-1")
    const raced = await Promise.all([
      send(ana, channel.id, "twice?", "client-2"),
      send(ana, channel.id, "twice?", "client-2"),
    ])
    expect(first.status).toBe(201)
    expect(again.status).toBe(200)
    expect(again.body.message.id).toBe(first.body.message.id)
    expect(raced.map((r) => r.body.message.id)[0]).toBe(raced[1]?.body.message.id)
    const list = await ana.call("GET", `/api/chat/channels/${channel.id}/messages`)
    expect(list.body.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2])
  })

  test("rejects blank and oversized bodies", async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "x", visibility: "public" })
    expect((await send(ana, channel.id, "   \n ")).status).toBe(400)
    expect((await send(ana, channel.id, "a".repeat(8001))).status).toBe(400)
  })

  test("authors edit their messages; authors and workspace owners delete them", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "x", visibility: "public" })
    await ben.call("POST", `/api/chat/channels/${channel.id}/join`)
    await owner.call("POST", `/api/chat/channels/${channel.id}/join`)
    const a = (await send(ana, channel.id, "first")).body.message
    const b = (await send(ana, channel.id, "second")).body.message

    expect((await ben.call("PATCH", `/api/chat/messages/${a.id}`, { body: "hack" })).status).toBe(
      403,
    )
    const edited = await ana.call("PATCH", `/api/chat/messages/${a.id}`, { body: "first!" })
    expect(edited.body.message).toMatchObject({ body: "first!", seq: 1 })
    expect(edited.body.message.editedAt).toBeString()

    expect((await ben.call("DELETE", `/api/chat/messages/${a.id}`)).status).toBe(403)
    expect((await ana.call("DELETE", `/api/chat/messages/${a.id}`)).status).toBe(204)
    expect((await owner.call("DELETE", `/api/chat/messages/${b.id}`)).status).toBe(204)
    const list = await ana.call("GET", `/api/chat/channels/${channel.id}/messages`)
    expect(list.body.messages).toEqual([])
  })

  test("resolve task keys and mentions in the body, but not inside code", async () => {
    const t = await createTestApp()
    const { owner, anaId, project, workspaceId } = await team(t)
    const task = (
      await owner.call("POST", `/api/projects/${project.id}/tasks`, { title: "Fix login" })
    ).body.task
    const channel = await createChannel(owner, workspaceId, {
      name: "dev",
      visibility: "public",
      memberIds: [anaId],
    })
    await signIn(t.app, "o@example.com")
    const outsiderId = await userId(t, "o@example.com")
    const body = [
      `${mentionToken(anaId)} can you look at ${task.key}?`,
      `Not ${project.key}-999, not \`${task.key}\`, not ${mentionToken(outsiderId)}.`,
      "```",
      mentionToken(anaId),
      "```",
    ].join("\n")
    const sent = await send(owner, channel.id, body)
    expect(sent.body.message.mentions).toEqual([anaId])
    expect(sent.body.message.tasks).toEqual([
      {
        id: task.id,
        key: task.key,
        title: "Fix login",
        status: task.status,
        projectId: project.id,
      },
    ])
    // Edits re-read the body.
    const edited = await owner.call("PATCH", `/api/chat/messages/${sent.body.message.id}`, {
      body: "never mind",
    })
    expect(edited.body.message).toMatchObject({ mentions: [], tasks: [] })
  })

  test("links get previews fetched in the background, sent as an update", async () => {
    const seen: string[] = []
    const t = await createTestApp(
      {},
      {
        preview: async (url) => {
          seen.push(url)
          return url.includes("broken")
            ? null
            : {
                kind: "page",
                title: "Example",
                description: "An example page",
                imageUrl: "https://example.com/og.png",
                siteName: "Example",
              }
        },
      },
    )
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "links", visibility: "public" })
    const sent = await send(
      ana,
      channel.id,
      "See https://example.com/a, and https://broken.example.com and `https://code.example.com`",
    )
    expect(sent.body.message.embeds).toEqual([])
    await t.chat.drain()
    expect(seen).toEqual(["https://example.com/a", "https://broken.example.com/"])
    const list = await ana.call("GET", `/api/chat/channels/${channel.id}/messages`)
    expect(list.body.messages[0].embeds).toEqual([
      {
        url: "https://example.com/a",
        kind: "page",
        title: "Example",
        description: "An example page",
        imageUrl: "https://example.com/og.png",
        siteName: "Example",
      },
    ])
    // A second message with the same link reuses the stored preview.
    await send(ana, channel.id, "again https://example.com/a")
    await t.chat.drain()
    expect(seen).toHaveLength(2)
  })
})

describe("unread counts", () => {
  test("count others' messages and mentions after the read position", async () => {
    const t = await createTestApp()
    const { ana, ben, anaId, benId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "room",
      visibility: "public",
      memberIds: [benId],
    })
    await send(ana, channel.id, "mine")
    await send(ben, channel.id, "one")
    await send(ben, channel.id, `two ${mentionToken(anaId)}`)

    const [room] = await conversations(ana, workspaceId)
    expect(room).toMatchObject({ unread: 2, mentions: 1, lastReadSeq: 1 })
    expect(room?.lastMessage?.body).toBe(`two ${mentionToken(anaId)}`)
    // Ben wrote the last message, so he has read up to it.
    expect((await conversations(ben, workspaceId))[0]).toMatchObject({ unread: 0, lastReadSeq: 3 })

    expect(
      (await ana.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 2 })).status,
    ).toBe(204)
    expect((await conversations(ana, workspaceId))[0]).toMatchObject({ unread: 1, mentions: 1 })
    // Positions never move back, and never past the newest message.
    await ana.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 1 })
    await ana.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 99 })
    expect((await conversations(ana, workspaceId))[0]).toMatchObject({
      unread: 0,
      mentions: 0,
      lastReadSeq: 3,
    })
  })

  test("read positions are buffered and written on drain", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "room",
      visibility: "public",
      memberIds: [benId],
    })
    await send(ana, channel.id, "hello")
    await ben.call("POST", `/api/chat/channels/${channel.id}/read`, { seq: 1 })
    const stored = () =>
      t.db
        .selectFrom("chatMembers")
        .select("lastReadSeq")
        .where("channelId", "=", channel.id)
        .where("userId", "=", benId)
        .executeTakeFirstOrThrow()
    expect((await stored()).lastReadSeq).toBe(0)
    expect(t.chat.reads.size).toBe(1)
    await t.chat.drain()
    expect((await stored()).lastReadSeq).toBe(1)
    expect(t.chat.reads.size).toBe(0)
  })
})

describe("search", () => {
  test("finds messages in channels the caller can read, newest first", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, workspaceId } = await team(t)
    const pub = await createChannel(ana, workspaceId, { name: "pub", visibility: "public" })
    const priv = await createChannel(ana, workspaceId, { name: "priv", visibility: "private" })
    const dm = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel
    await send(ana, pub.id, "Deploy at noon")
    await send(ana, priv.id, "deploy secret")
    await send(ana, dm.id, "deploy 100% done_ok")

    const search = (client: Client, q: string, extra = "") =>
      client
        .call(
          "GET",
          `/api/workspaces/${workspaceId}/chat/search?q=${encodeURIComponent(q)}${extra}`,
        )
        .then((r) => r.body.results.map((x: { message: { body: string } }) => x.message.body))

    expect(await search(ana, "DEPLOY")).toEqual([
      "deploy 100% done_ok",
      "deploy secret",
      "Deploy at noon",
    ])
    expect(await search(ben, "deploy")).toEqual(["deploy 100% done_ok", "Deploy at noon"])
    // LIKE wildcards are literal.
    expect(await search(ana, "100%")).toEqual(["deploy 100% done_ok"])
    expect(await search(ana, "e_o")).toEqual(["deploy 100% done_ok"])
    expect(await search(ana, "deploy", `&channelId=${pub.id}`)).toEqual(["Deploy at noon"])
    const full = await ana.call("GET", `/api/workspaces/${workspaceId}/chat/search?q=noon`)
    expect(full.body.results[0].channel).toMatchObject({ id: pub.id, name: "pub" })
  })
})
