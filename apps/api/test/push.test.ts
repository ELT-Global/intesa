import { describe, expect, test } from "bun:test"
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto"
import webpush from "web-push"
import { mentionToken } from "../src/chat/schemas"
import { chatPreview } from "../src/push/notifications"
import { isPushEndpoint } from "../src/push/schemas"
import { type PushPayload, webPushDeliver } from "../src/push/service"
import {
  addMember,
  addTag,
  type Client,
  clientWithToken,
  createTestApp,
  setupProject,
  signIn,
  type TestApp,
  userId,
} from "./helpers"

const keys = {
  p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
  auth: "tBHItJI5svbpez7KI4CCXg",
}
const endpointFor = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`

const subscribe = (client: Client, name: string) =>
  client.call("PUT", "/api/me/push/subscription", { endpoint: endpointFor(name), keys })

async function team(t: TestApp) {
  const { owner, workspaceId, project } = await setupProject(t, "owner@example.com")
  const ana = await signIn(t.app, "ana@example.com", "Ana")
  const ben = await signIn(t.app, "ben@example.com", "Ben")
  const anaId = await addMember(t, workspaceId, "ana@example.com")
  const benId = await addMember(t, workspaceId, "ben@example.com")
  const ownerId = await userId(t, "owner@example.com")
  const slug = (
    await t.db
      .selectFrom("workspaces")
      .select("slug")
      .where("id", "=", workspaceId)
      .executeTakeFirstOrThrow()
  ).slug
  return { owner, ana, ben, ownerId, anaId, benId, workspaceId, project, slug }
}

// Pushes are sent after the response; waits for them.
const sent = async (t: TestApp) => {
  await t.push.drain()
  return t.pushes.splice(0)
}

describe("subscriptions", () => {
  test("a browser registers, gets the public key, and turns notifications off", async () => {
    const t = await createTestApp()
    const ana = await signIn(t.app, "ana@example.com", "Ana")

    const key = await ana.call("GET", "/api/me/push")
    expect(key.status).toBe(200)
    expect(key.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/)
    // The key pair is kept, so subscriptions stay valid.
    expect((await ana.call("GET", "/api/me/push")).body.publicKey).toBe(key.body.publicKey)

    expect((await subscribe(ana, "a1")).status).toBe(204)
    expect((await subscribe(ana, "a1")).status).toBe(204)
    expect(await t.db.selectFrom("pushSubscriptions").selectAll().execute()).toHaveLength(1)

    const off = await ana.call("DELETE", "/api/me/push/subscription", {
      endpoint: endpointFor("a1"),
    })
    expect(off.status).toBe(204)
    expect(await t.db.selectFrom("pushSubscriptions").selectAll().execute()).toHaveLength(0)
  })

  test("a browser belongs to whoever registered it last, and only they can remove it", async () => {
    const t = await createTestApp()
    const ana = await signIn(t.app, "ana@example.com", "Ana")
    const ben = await signIn(t.app, "ben@example.com", "Ben")
    await subscribe(ana, "shared")
    await subscribe(ben, "shared")
    const rows = await t.db.selectFrom("pushSubscriptions").select("userId").execute()
    expect(rows).toEqual([{ userId: await userId(t, "ben@example.com") }])

    await ana.call("DELETE", "/api/me/push/subscription", { endpoint: endpointFor("shared") })
    expect(await t.db.selectFrom("pushSubscriptions").selectAll().execute()).toHaveLength(1)
  })

  test("signing out removes the subscriptions saved in that session", async () => {
    const t = await createTestApp()
    const ana = await signIn(t.app, "ana@example.com", "Ana")
    const elsewhere = await signIn(t.app, "ana@example.com", "Ana")
    await subscribe(ana, "laptop")
    await subscribe(elsewhere, "phone")
    expect((await ana.call("POST", "/api/auth/logout")).status).toBe(204)
    const left = await t.db.selectFrom("pushSubscriptions").select("endpoint").execute()
    expect(left).toEqual([{ endpoint: endpointFor("phone") }])
  })

  test("only push services' https endpoints are accepted", async () => {
    const t = await createTestApp()
    const ana = await signIn(t.app, "ana@example.com", "Ana")
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://169.254.169.254/latest",
      "https://localhost/x",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/x",
      "https://user@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "not a url",
    ]) {
      const res = await ana.call("PUT", "/api/me/push/subscription", { endpoint, keys })
      expect(res.status, endpoint).toBe(400)
    }
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/x",
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/x",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ]) {
      expect(isPushEndpoint(endpoint), endpoint).toBe(true)
    }
  })

  test("needs a browser session, not a token", async () => {
    const t = await createTestApp()
    const ana = await signIn(t.app, "ana@example.com", "Ana")
    const token = await ana.call("POST", "/api/me/tokens", { name: "cli", scope: "write" })
    const cli = clientWithToken(t.app, token.body.token)
    expect((await cli.call("GET", "/api/me/push")).status).toBe(403)
    expect((await subscribe(cli, "x")).status).toBe(403)
  })

  test("a test notification goes to this browser only and says whether it arrived", async () => {
    const t = await createTestApp(
      {},
      { pushStatus: (s) => (s.endpoint.endsWith("gone") ? 410 : 201) },
    )
    const ana = await signIn(t.app, "ana@example.com", "Ana")
    await subscribe(ana, "here")
    await subscribe(ana, "elsewhere")
    await subscribe(ana, "gone")

    const res = await ana.call("POST", "/api/me/push/test", { endpoint: endpointFor("here") })
    expect(res.body).toEqual({ delivered: true })
    expect(t.pushes.map((p) => p.endpoint)).toEqual([endpointFor("here")])
    expect(t.pushes[0]?.payload).toMatchObject({ title: "Notifications are on", url: "/settings" })

    // A subscription the push service has forgotten is removed.
    const gone = await ana.call("POST", "/api/me/push/test", { endpoint: endpointFor("gone") })
    expect(gone.body).toEqual({ delivered: false })
    const left = await t.db.selectFrom("pushSubscriptions").select("endpoint").execute()
    expect(left.map((r) => r.endpoint).sort()).toEqual([
      endpointFor("elsewhere"),
      endpointFor("here"),
    ])

    const unknown = await ana.call("POST", "/api/me/push/test", { endpoint: endpointFor("nope") })
    expect(unknown.status).toBe(404)
  })
})

describe("chat notifications", () => {
  test("direct messages notify the other person on every browser they turned it on in", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, slug, workspaceId } = await team(t)
    await subscribe(ana, "ana")
    await subscribe(ben, "ben-laptop")
    await subscribe(ben, "ben-phone")
    const direct = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel as { id: string }

    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, {
      body: "**Lunch** at [noon](https://x.example)?",
    })
    const pushes = await sent(t)
    expect(pushes.map((p) => p.endpoint).sort()).toEqual([
      endpointFor("ben-laptop"),
      endpointFor("ben-phone"),
    ])
    expect(pushes[0]?.payload).toEqual({
      title: "Ana",
      body: "Lunch at noon?",
      url: `/w/${slug}/chat/${direct.id}`,
      tag: `chat:${direct.id}`,
    })
  })

  test("channel messages notify only the members they mention", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, benId, ownerId, workspaceId } = await team(t)
    await subscribe(ben, "ben")
    await subscribe(owner, "owner")
    const channel = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
        name: "design",
        visibility: "private",
        memberIds: [benId],
      })
    ).body.channel as { id: string }
    const post = (body: string) =>
      ana.call("POST", `/api/chat/channels/${channel.id}/messages`, { body })

    await post("no one in particular")
    expect(await sent(t)).toEqual([])

    // The owner is mentioned but cannot read the private channel.
    await post(`${mentionToken(benId)} and ${mentionToken(ownerId)}, look`)
    const pushes = await sent(t)
    expect(pushes.map((p) => p.endpoint)).toEqual([endpointFor("ben")])
    expect(pushes[0]?.payload).toMatchObject({
      title: "Ana in #design",
      body: "@Ben and @owner, look",
    })
  })

  test("nobody is notified of their own messages, nor while looking at that workspace", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, workspaceId } = await team(t)
    await subscribe(ana, "ana")
    await subscribe(ben, "ben")
    const direct = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel as { id: string }
    const socket = { send() {}, close() {} }
    t.chat.hub.add(benId, socket)
    t.chat.hub.setAttentive(socket, workspaceId)

    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, { body: "hi" })
    expect(await sent(t)).toEqual([])

    // Ben looks at another workspace: the app shows no toast for this one, so he gets a push.
    t.chat.hub.setAttentive(socket, "another-workspace")
    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, { body: "over here" })
    expect((await sent(t)).map((p) => p.endpoint)).toEqual([endpointFor("ben")])

    // Ben's tab went to the background.
    t.chat.hub.setAttentive(socket, null)
    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, { body: "still there?" })
    expect((await sent(t)).map((p) => p.endpoint)).toEqual([endpointFor("ben")])
  })

  test("a browser the push service has forgotten is removed, and the others still get it", async () => {
    const t = await createTestApp(
      {},
      {
        pushStatus: (s) => {
          if (s.endpoint.endsWith("broken")) throw new Error("connection reset")
          return s.endpoint.endsWith("gone") ? 410 : 201
        },
      },
    )
    const { ana, ben, benId, workspaceId } = await team(t)
    for (const name of ["broken", "gone", "fine"]) await subscribe(ben, name)
    const direct = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel as { id: string }

    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, { body: "hi" })
    expect((await sent(t)).map((p) => p.endpoint).sort()).toEqual(
      ["broken", "fine", "gone"].map(endpointFor),
    )
    const left = await t.db.selectFrom("pushSubscriptions").select("endpoint").execute()
    expect(left.map((r) => r.endpoint).sort()).toEqual([endpointFor("broken"), endpointFor("fine")])
  })

  test("a retried send does not notify twice", async () => {
    const t = await createTestApp()
    const { ana, ben, benId, workspaceId } = await team(t)
    await subscribe(ben, "ben")
    const direct = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/direct`, { userId: benId })
    ).body.channel as { id: string }
    const body = { body: "once", clientId: "c-1" }
    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, body)
    await ana.call("POST", `/api/chat/channels/${direct.id}/messages`, body)
    expect(await sent(t)).toHaveLength(1)
  })

  test("previews read as plain text", () => {
    const names = new Map([["11111111-1111-1111-1111-111111111111", "Ana"]])
    expect(
      chatPreview({ body: "# Title\n- one\n> quoted `code` ~~old~~", attachments: [] }, names),
    ).toBe("Title one quoted code old")
    expect(
      chatPreview(
        { body: `hey ${mentionToken("11111111-1111-1111-1111-111111111111")}`, attachments: [] },
        names,
      ),
    ).toBe("hey @Ana")
    expect(chatPreview({ body: "snake_case stays", attachments: [] }, names)).toBe(
      "snake_case stays",
    )
    expect(chatPreview({ body: "x".repeat(300), attachments: [] }, names)).toHaveLength(180)
    expect(chatPreview({ body: "", attachments: [{}, {}] as never }, names)).toBe("Sent 2 files")
  })
})

describe("task assignment notifications", () => {
  test("creating a task notifies its assignees, but not the person who assigned themselves", async () => {
    const t = await createTestApp()
    const { owner, ben, ownerId, benId, project, slug } = await team(t)
    await subscribe(owner, "owner")
    await subscribe(ben, "ben")
    const res = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
      title: "Fix the login page",
      status: "todo",
      assigneeIds: [ownerId, benId],
    })
    const pushes = await sent(t)
    expect(pushes.map((p) => p.endpoint)).toEqual([endpointFor("ben")])
    expect(pushes[0]?.payload).toEqual({
      title: `owner assigned you ${project.key}-1`,
      body: "Fix the login page",
      url: `/w/${slug}/projects/${project.id}?task=${res.body.task.id}`,
      tag: `task:${res.body.task.id}`,
    })
  })

  test("editing a task notifies only the people newly assigned", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, anaId, benId, project } = await team(t)
    await subscribe(ana, "ana")
    await subscribe(ben, "ben")
    const task = (
      await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "Ship it",
        status: "todo",
        assigneeIds: [anaId],
      })
    ).body.task as { id: string }
    expect((await sent(t)).map((p) => p.endpoint)).toEqual([endpointFor("ana")])

    await owner.call("PATCH", `/api/tasks/${task.id}`, { assigneeIds: [anaId, benId] })
    expect((await sent(t)).map((p) => p.endpoint)).toEqual([endpointFor("ben")])

    // A rejected edit notifies nobody.
    const bad = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      assigneeIds: [anaId, benId, crypto.randomUUID()],
    })
    expect(bad.status).toBe(400)
    // Other edits, and removing someone, notify nobody.
    await owner.call("PATCH", `/api/tasks/${task.id}`, { title: "Ship it now" })
    await owner.call("PATCH", `/api/tasks/${task.id}`, { assigneeIds: [benId] })
    expect(await sent(t)).toEqual([])
  })

  test("promoting a subtask notifies the people it newly assigns", async () => {
    const t = await createTestApp()
    const { owner, ana, ben, anaId, benId, project } = await team(t)
    await subscribe(ana, "ana")
    await subscribe(ben, "ben")
    const parent = (
      await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "Parent",
        status: "todo",
      })
    ).body.task as { id: string }
    const sub = (
      await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "Child",
        status: "todo",
        parentTaskId: parent.id,
        assigneeIds: [anaId],
      })
    ).body.task as { id: string }
    await sent(t)

    const res = await owner.call("POST", `/api/tasks/${sub.id}/promote`, {
      assigneeIds: [anaId, benId],
    })
    expect(res.status).toBe(200)
    expect((await sent(t)).map((p) => p.endpoint)).toEqual([endpointFor("ben")])
  })

  test("a regression task opened from a bug notifies its assignees", async () => {
    const t = await createTestApp()
    const { owner, ben, benId, project, workspaceId } = await team(t)
    await subscribe(ben, "ben")
    const bugTag = await addTag(t, workspaceId, "bug")
    const first = (
      await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "Search is slow",
        status: "todo",
        tagIds: [bugTag],
      })
    ).body.task as { id: string }
    await owner.call("PATCH", `/api/tasks/${first.id}`, {
      status: "complete",
      reviewedById: null,
      testedById: null,
    })
    const [bug] = (await owner.call("GET", `/api/projects/${project.id}/bugs`)).body.bugs
    await sent(t)

    const res = await owner.call("POST", `/api/bugs/${bug.id}/tasks`, { assigneeIds: [benId] })
    expect(res.status).toBe(201)
    const pushes = await sent(t)
    expect(pushes.map((p) => p.endpoint)).toEqual([endpointFor("ben")])
    expect(pushes[0]?.payload.body).toBe("Search is slow")
  })
})

// RFC 8291: what the browser does with a push it receives.
function decryptPush(body: Uint8Array, browser: ReturnType<typeof createECDH>, auth: Buffer) {
  const buf = Buffer.from(body)
  const salt = buf.subarray(0, 16)
  const idLength = buf.readUInt8(20)
  const serverKey = buf.subarray(21, 21 + idLength)
  const ciphertext = buf.subarray(21 + idLength)
  const shared = browser.computeSecret(serverKey)
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), serverKey])
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, keyInfo, 32))
  const info = (label: string) => Buffer.from(`Content-Encoding: ${label}\0`)
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, info("aes128gcm"), 16))
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, info("nonce"), 12))
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce)
  decipher.setAuthTag(ciphertext.subarray(-16))
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()])
  // The last record ends with a 0x02 delimiter, then padding.
  return padded.subarray(0, padded.lastIndexOf(2)).toString("utf8")
}

describe("delivery", () => {
  test("encrypts the payload for the browser and signs the request with the VAPID key", async () => {
    let received: { headers: Headers; body: Uint8Array } | undefined
    const service = Bun.serve({
      port: 0,
      async fetch(req) {
        received = { headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) }
        return new Response(null, { status: 201 })
      },
    })
    try {
      const browser = createECDH("prime256v1")
      browser.generateKeys()
      const auth = randomBytes(16)
      const vapid = { subject: "mailto:push@localhost", ...webpush.generateVAPIDKeys() }
      const payload: PushPayload = {
        title: "Ana",
        body: "Lunch? 🍜",
        url: "/w/x/chat/1",
        tag: "chat:1",
      }

      const status = await webPushDeliver(
        {
          endpoint: `http://localhost:${service.port}/push/abc`,
          p256dh: browser.getPublicKey("base64url"),
          auth: auth.toString("base64url"),
        },
        payload,
        vapid,
      )
      expect(status).toBe(201)
      if (!received) throw new Error("nothing received")
      expect(received.headers.get("content-encoding")).toBe("aes128gcm")
      expect(received.headers.get("ttl")).toBe("86400")
      const [, jwt, key] = /^vapid t=(\S+), k=(\S+)$/.exec(
        received.headers.get("authorization") ?? "",
      ) ?? ["", "", ""]
      expect(key).toBe(vapid.publicKey)
      const claims = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString())
      expect(claims).toMatchObject({
        aud: `http://localhost:${service.port}`,
        sub: "mailto:push@localhost",
      })
      expect(JSON.parse(decryptPush(received.body, browser, auth))).toEqual(payload)
    } finally {
      await service.stop(true)
    }
  })
})
