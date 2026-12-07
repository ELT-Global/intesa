import { describe, expect, test } from "bun:test"
import { CHAT_PINS_MAX } from "../src/chat/schemas"
import {
  addMember,
  type Client,
  createTestApp,
  setupProject,
  signIn,
  type TestApp,
  userId,
} from "./helpers"

async function team(t: TestApp) {
  const { owner, workspaceId } = await setupProject(t, "owner@example.com")
  const ana = await signIn(t.app, "ana@example.com", "Ana")
  const ben = await signIn(t.app, "ben@example.com", "Ben")
  const anaId = await addMember(t, workspaceId, "ana@example.com")
  const benId = await addMember(t, workspaceId, "ben@example.com")
  const ownerId = await userId(t, "owner@example.com")
  return { owner, ana, ben, ownerId, anaId, benId, workspaceId }
}

const createChannel = async (
  client: Client,
  workspaceId: string,
  body: Record<string, unknown>,
) => {
  const res = await client.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, body)
  expect(res.status).toBe(201)
  return res.body.channel as { id: string }
}

const send = async (client: Client, channelId: string, body: string) => {
  const res = await client.call("POST", `/api/chat/channels/${channelId}/messages`, { body })
  expect(res.status).toBe(201)
  return res.body.message as { id: string }
}

const pin = (client: Client, messageId: string) =>
  client.call("PUT", `/api/chat/messages/${messageId}/pin`)
const unpin = (client: Client, messageId: string) =>
  client.call("DELETE", `/api/chat/messages/${messageId}/pin`)
const pins = async (client: Client, channelId: string) => {
  const res = await client.call("GET", `/api/chat/channels/${channelId}/pins`)
  expect(res.status).toBe(200)
  return (res.body.messages as { body: string }[]).map((m) => m.body)
}
const pinCount = async (client: Client, channelId: string) =>
  (await client.call("GET", `/api/chat/channels/${channelId}`)).body.channel.pinCount as number

describe("pins", () => {
  test("pinning and unpinning are idempotent; pins list newest pin first", async () => {
    const t = await createTestApp()
    const { ana, ben, anaId, benId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "room",
      visibility: "private",
      memberIds: [benId],
    })
    const first = await send(ana, channel.id, "first")
    const second = await send(ana, channel.id, "second")
    expect(
      (await ana.call("GET", `/api/chat/channels/${channel.id}/messages`)).body.messages,
    ).toMatchObject([{ pinned: null }, { pinned: null }])

    const pinned = await pin(ben, first.id)
    expect(pinned.status).toBe(200)
    expect(pinned.body.message.pinned).toMatchObject({ by: { id: benId, name: "Ben" } })
    const at = pinned.body.message.pinned.at as string
    // Pinning again keeps who pinned it and when.
    const again = await pin(ana, first.id)
    expect(again.body.message.pinned).toEqual(pinned.body.message.pinned)
    expect(again.body.message.pinned.at).toBe(at)

    await pin(ana, second.id)
    expect(await pins(ben, channel.id)).toEqual(["second", "first"])
    expect(await pinCount(ana, channel.id)).toBe(2)
    const listed = await ana.call("GET", `/api/workspaces/${workspaceId}/chat`)
    expect(listed.body.conversations[0].pinCount).toBe(2)

    const unpinned = await unpin(ana, first.id)
    expect(unpinned.status).toBe(200)
    expect(unpinned.body.message.pinned).toBeNull()
    expect((await unpin(ana, first.id)).body.message.pinned).toBeNull()
    expect(await pins(ana, channel.id)).toEqual(["second"])
    expect(await pinCount(ana, channel.id)).toBe(1)

    // Pinned by someone else, now by Ana.
    expect((await pin(ana, first.id)).body.message.pinned.by.id).toBe(anaId)
    expect(await pins(ana, channel.id)).toEqual(["first", "second"])
  })

  test("anyone who can write in the conversation can pin", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, benId, workspaceId } = await team(t)
    const secret = await createChannel(ana, workspaceId, { name: "secret", visibility: "private" })
    const hidden = await send(ana, secret.id, "hidden")
    // Outsiders of a private channel cannot tell the message exists.
    expect((await pin(ben, hidden.id)).status).toBe(404)
    expect((await unpin(ben, hidden.id)).status).toBe(404)
    expect((await ben.call("GET", `/api/chat/channels/${secret.id}/pins`)).status).toBe(404)

    // A public channel can be read without joining, but pinning takes joining.
    const general = await createChannel(ana, workspaceId, { name: "general", visibility: "public" })
    const hello = await send(ana, general.id, "hello")
    expect((await pin(ben, hello.id)).status).toBe(403)
    expect(await pins(ben, general.id)).toEqual([])
    await ben.call("POST", `/api/chat/channels/${general.id}/join`)
    expect((await pin(ben, hello.id)).status).toBe(200)
    expect(await pins(owner, general.id)).toEqual(["hello"])

    // Either person in a direct conversation, while both are in the workspace.
    const direct = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel as { id: string }
    const dm = await send(ana, direct.id, "psst")
    expect((await pin(ben, dm.id)).status).toBe(200)
    expect((await pin(owner, dm.id)).status).toBe(404)
    await t.db
      .deleteFrom("workspaceMembers")
      .where("workspaceId", "=", workspaceId)
      .where("userId", "=", benId)
      .execute()
    expect((await unpin(ana, dm.id)).status).toBe(403)
  })

  test(`a conversation holds at most ${CHAT_PINS_MAX} pins`, async () => {
    const t = await createTestApp()
    const { ana, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, { name: "busy", visibility: "public" })
    const ids: string[] = []
    for (let i = 0; i <= CHAT_PINS_MAX; i++) ids.push((await send(ana, channel.id, `m${i}`)).id)
    const [extra, ...rest] = ids.reverse() as [string, ...string[]]
    await t.db
      .updateTable("chatMessages")
      .set({ pinnedAt: new Date().toISOString() })
      .where("id", "in", rest)
      .execute()

    const refused = await pin(ana, extra)
    expect(refused.status).toBe(400)
    expect(refused.body.message).toContain(`at most ${CHAT_PINS_MAX} pinned messages`)
    expect(await pins(ana, channel.id)).not.toContain(`m${CHAT_PINS_MAX}`)
    // Re-pinning one already pinned is still fine at the cap.
    expect((await pin(ana, rest[0] as string)).status).toBe(200)
    expect(await pinCount(ana, channel.id)).toBe(CHAT_PINS_MAX)

    await unpin(ana, rest[0] as string)
    expect((await pin(ana, extra)).status).toBe(200)
    expect((await pins(ana, channel.id))[0]).toBe(`m${CHAT_PINS_MAX}`)
  })

  test("a pin outlives the person who made it, and goes with its message", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, workspaceId } = await team(t)
    const channel = await createChannel(ana, workspaceId, {
      name: "room",
      visibility: "public",
      memberIds: [benId],
    })
    const message = await send(ana, channel.id, "keep")
    await pin(ben, message.id)
    // Users are not deleted through the API; the foreign key clears the pinner if one is.
    await t.db.deleteFrom("users").where("id", "=", benId).execute()
    const [kept] = (await ana.call("GET", `/api/chat/channels/${channel.id}/pins`)).body.messages
    expect(kept.pinned).toMatchObject({ by: null })
    expect(typeof kept.pinned.at).toBe("string")

    expect((await ana.call("DELETE", `/api/chat/messages/${message.id}`)).status).toBe(204)
    expect(await pins(ana, channel.id)).toEqual([])
    expect(await pinCount(ana, channel.id)).toBe(0)
  })
})

describe("one message", () => {
  test("is read with its conversation by anyone who can read the conversation", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, workspaceId } = await team(t)
    const room = await createChannel(ana, workspaceId, { name: "room", visibility: "private" })
    const open = await createChannel(ana, workspaceId, { name: "open", visibility: "public" })
    const secret = await send(ana, room.id, "secret")
    const hello = await send(ana, open.id, "hello")

    const got = await ana.call("GET", `/api/chat/messages/${secret.id}`)
    expect(got.status).toBe(200)
    expect(got.body.message.body).toBe("secret")
    expect(got.body.channel).toMatchObject({ id: room.id, name: "room" })
    // Not in the private channel: as if it did not exist.
    expect((await ben.call("GET", `/api/chat/messages/${secret.id}`)).status).toBe(404)
    // A public channel reads without joining it.
    expect((await ben.call("GET", `/api/chat/messages/${hello.id}`)).body.message.body).toBe(
      "hello",
    )
    expect((await owner.call("GET", `/api/chat/messages/${crypto.randomUUID()}`)).status).toBe(404)
  })
})
