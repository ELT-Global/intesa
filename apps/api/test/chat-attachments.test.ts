import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { strToU8, zipSync } from "fflate"
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENTS_MAX,
  CHAT_PENDING_ATTACHMENTS_MAX,
  CHAT_VIDEO_MAX_BYTES,
} from "../src/chat/schemas"
import { sweepPendingAttachments } from "../src/chat/service"
import {
  addMember,
  type Client,
  createTestApp,
  setupProject,
  signIn,
  type TestApp,
  userId,
} from "./helpers"

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0, 1, 128, 255])])
const zip = (files: Record<string, string>) =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))))
const DOCX = zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": "<w:document/>" })
const XLSX = zip({ "[Content_Types].xml": "<Types/>", "xl/workbook.xml": "<workbook/>" })
const PPTX = zip({ "[Content_Types].xml": "<Types/>", "ppt/presentation.xml": "<p/>" })
const MP4 = Buffer.concat([
  Buffer.from("00000018", "hex"),
  Buffer.from("ftypmp42"),
  Buffer.alloc(48),
])
const WEBM = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.from("4282847765626d", "hex")])
const odf = (mimetype: string) => zip({ mimetype, "content.xml": "<office:document-content/>" })

type Attachment = { id: string; name: string; mimeType: string; size: number; url: string }

async function setup() {
  const t = await createTestApp()
  const { owner, workspaceId, project } = await setupProject(t, "owner@example.com")
  const ana = await signIn(t.app, "ana@example.com", "Ana")
  const ben = await signIn(t.app, "ben@example.com", "Ben")
  await addMember(t, workspaceId, "ana@example.com")
  const benId = await addMember(t, workspaceId, "ben@example.com")
  const channel = (
    await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
      name: "room",
      visibility: "private",
      memberIds: [benId],
    })
  ).body.channel as { id: string }
  const ownerId = await userId(t, "owner@example.com")
  return { t, owner, ana, ben, benId, ownerId, workspaceId, project, channel }
}

const upload = (
  client: Client,
  channelId: string,
  name: string,
  content: string | Buffer,
  type = "",
) => {
  const body = new FormData()
  body.set("file", new File([content], name, { type }))
  return client.request(`/api/chat/channels/${channelId}/attachments`, { method: "POST", body })
}

const uploaded = async (
  client: Client,
  channelId: string,
  name: string,
  content: string | Buffer,
) => {
  const res = await upload(client, channelId, name, content)
  expect(res.status).toBe(201)
  return ((await res.json()) as { attachment: Attachment }).attachment
}

const send = (client: Client, channelId: string, body: Record<string, unknown>) =>
  client.call("POST", `/api/chat/channels/${channelId}/messages`, body)

const messages = async (client: Client, channelId: string) =>
  (await client.call("GET", `/api/chat/channels/${channelId}/messages`)).body.messages as {
    id: string
    body: string
    attachments: Attachment[]
  }[]

const blobCount = async (t: TestApp) =>
  (await t.db.selectFrom("blobs").select("hash").execute()).length
const hasBlob = async (t: TestApp, content: Buffer) =>
  Boolean(
    await t.db
      .selectFrom("blobs")
      .select("hash")
      .where("hash", "=", createHash("sha256").update(content).digest("hex"))
      .executeTakeFirst(),
  )

describe("chat attachments", () => {
  test("takes images, videos, PDFs, text, office documents and zips, typed by extension", async () => {
    const { ana, channel } = await setup()
    const cases: [string, string | Buffer, string][] = [
      ["shot.png", PNG, "image/png"],
      ["photo.JPG", Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(8)]), "image/jpeg"],
      ["anim.gif", Buffer.from("GIF89a\u0001\u0000"), "image/gif"],
      ["pic.webp", Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "), "image/webp"],
      ["demo.mp4", MP4, "video/mp4"],
      ["demo.webm", WEBM, "video/webm"],
      ["spec.pdf", PDF, "application/pdf"],
      ["notes.txt", "plain words", "text/plain"],
      ["server.log", "line 1\nline 2", "text/plain"],
      ["readme.md", "# Title", "text/markdown"],
      ["rows.csv", "a,b\n1,2", "text/csv"],
      ["rows.tsv", "a\tb", "text/tab-separated-values"],
      ["data.json", '{"a":1}', "application/json"],
      ["ci.yml", "a: 1", "application/yaml"],
      ["ci.yaml", "a: 1", "application/yaml"],
      [
        "report.docx",
        DOCX,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ],
      ["sheet.xlsx", XLSX, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      [
        "deck.pptx",
        PPTX,
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ],
      [
        "doc.odt",
        odf("application/vnd.oasis.opendocument.text"),
        "application/vnd.oasis.opendocument.text",
      ],
      [
        "sheet.ods",
        odf("application/vnd.oasis.opendocument.spreadsheet"),
        "application/vnd.oasis.opendocument.spreadsheet",
      ],
      [
        "deck.odp",
        odf("application/vnd.oasis.opendocument.presentation"),
        "application/vnd.oasis.opendocument.presentation",
      ],
      ["bundle.zip", zip({ "a.txt": "a" }), "application/zip"],
    ]
    for (const [name, content, mimeType] of cases) {
      const res = await upload(ana, channel.id, name, content)
      expect({ name, status: res.status }).toEqual({ name, status: 201 })
      const { attachment } = (await res.json()) as { attachment: Attachment }
      expect(attachment).toEqual({
        id: expect.any(String),
        name,
        mimeType,
        size: Buffer.from(content).length,
        url: `/api/chat/attachments/${attachment.id}`,
      })
      // Sent at once, so the unsent-files limit does not get in the way.
      expect(
        (await send(ana, channel.id, { body: "", attachmentIds: [attachment.id] })).status,
      ).toBe(201)
    }
    // The browser's type is ignored either way.
    const typed = await upload(ana, channel.id, "notes.txt", "words", "image/png")
    expect(((await typed.json()) as { attachment: Attachment }).attachment.mimeType).toBe(
      "text/plain",
    )
  })

  test("refuses SVG, renamed binaries, oversized files and bad names", async () => {
    const { ana, channel } = await setup()
    const refused: [string, string | Buffer][] = [
      ["logo.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>"],
      ["tool.exe", "MZ"],
      ["noextension", "text"],
      ["shot.jpg", PNG],
      ["shot.txt", PNG],
      ["fake.pdf", PNG],
      ["fake.docx", "not a zip"],
      ["wrong.docx", XLSX],
      ["wrong.odt", odf("application/vnd.oasis.opendocument.spreadsheet")],
      ["fake.zip", "PK but not really"],
      ["nul.txt", "a\u0000b"],
      ["latin1.csv", Buffer.from([0x63, 0x61, 0x66, 0xe9])],
      [`${"a".repeat(252)}.txt`, "long"],
      ["big.txt", Buffer.alloc(CHAT_ATTACHMENT_MAX_BYTES + 1, 0x61)],
      ["fake.mp4", PNG],
      ["mp4.webm", MP4],
    ]
    for (const [name, content] of refused) {
      const res = await upload(ana, channel.id, name, content)
      expect({ name: name.slice(0, 20), status: res.status }).toEqual({
        name: name.slice(0, 20),
        status: 400,
      })
    }
    const two = new FormData()
    two.append("file", new File(["a"], "a.txt"))
    two.append("file", new File(["b"], "b.txt"))
    const many = await ana.request(`/api/chat/channels/${channel.id}/attachments`, {
      method: "POST",
      body: two,
    })
    expect(many.status).toBe(400)
  })

  test("videos play inline, may be up to 25 MB, and are served in the ranges a player asks for", async () => {
    const { ana, channel } = await setup()
    const video = await uploaded(ana, channel.id, "demo.mp4", MP4)
    const whole = await ana.request(video.url)
    expect(whole.headers.get("content-disposition")).toStartWith("inline;")
    expect(whole.headers.get("content-security-policy")).toBeNull()
    expect(whole.headers.get("accept-ranges")).toBe("bytes")
    const part = await ana.request(video.url, { headers: { Range: "bytes=4-11" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe(`bytes 4-11/${MP4.length}`)
    expect(Buffer.from(await part.arrayBuffer()).toString()).toBe("ftypmp42")
    const pad = (bytes: number) => Buffer.concat([MP4, Buffer.alloc(bytes - MP4.length)])
    expect((await upload(ana, channel.id, "long.mp4", pad(CHAT_VIDEO_MAX_BYTES))).status).toBe(201)
    const tooBig = await upload(ana, channel.id, "longer.mp4", pad(CHAT_VIDEO_MAX_BYTES + 1))
    expect(tooBig.status).toBe(400)
    expect(((await tooBig.json()) as { message: string }).message).toContain("25 MB")
  }, 30_000)

  test("uploading takes being able to write in the conversation", async () => {
    const { owner, ben, ana, workspaceId, channel } = await setup()
    // Not in the private channel: it does not exist for them.
    expect((await upload(owner, channel.id, "a.txt", "a")).status).toBe(404)
    const general = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
        name: "general",
        visibility: "public",
      })
    ).body.channel as { id: string }
    expect((await upload(ben, general.id, "a.txt", "a")).status).toBe(403)
  })

  test("a pending file is the uploader's until sent; then the conversation's", async () => {
    const { ana, ben, channel } = await setup()
    const file = await uploaded(ana, channel.id, "shot.png", PNG)
    expect((await ana.request(file.url)).status).toBe(200)
    expect((await ben.request(file.url)).status).toBe(404)
    expect(await messages(ben, channel.id)).toEqual([])

    expect((await send(ana, channel.id, { body: "  " })).status).toBe(400)
    const sent = await send(ana, channel.id, { body: " \n ", attachmentIds: [file.id] })
    expect(sent.status).toBe(201)
    expect(sent.body.message).toMatchObject({ body: "", attachments: [file] })
    expect((await ben.request(file.url)).status).toBe(200)
    expect(await messages(ben, channel.id)).toMatchObject([{ body: "", attachments: [file] }])
  })

  test("a message lists its files in upload order, with text or without", async () => {
    const { ana, channel } = await setup()
    const a = await uploaded(ana, channel.id, "a.txt", "a")
    const b = await uploaded(ana, channel.id, "b.txt", "b")
    const sent = await send(ana, channel.id, {
      body: "two files",
      attachmentIds: [b.id, a.id, b.id],
    })
    expect(sent.status).toBe(201)
    expect(sent.body.message.attachments.map((f: Attachment) => f.name)).toEqual(["a.txt", "b.txt"])

    const ids = Array.from({ length: CHAT_ATTACHMENTS_MAX + 1 }, () => crypto.randomUUID())
    expect((await send(ana, channel.id, { body: "x", attachmentIds: ids })).status).toBe(400)
  })

  test("a file message may lose its text, a text-only one may not", async () => {
    const { ana, channel } = await setup()
    const file = await uploaded(ana, channel.id, "a.txt", "a")
    const withFile = (await send(ana, channel.id, { body: "see file", attachmentIds: [file.id] }))
      .body.message
    const plain = (await send(ana, channel.id, { body: "just text" })).body.message
    const edit = (id: string, body: string) =>
      ana.call("PATCH", `/api/chat/messages/${id}`, { body })
    const cleared = await edit(withFile.id, "   ")
    expect(cleared.status).toBe(200)
    expect(cleared.body.message.body).toBe("")
    expect((await edit(plain.id, " ")).status).toBe(400)
  })

  test("someone can hold only so many unsent files in a conversation", async () => {
    const { ana, channel } = await setup()
    for (let i = 0; i < CHAT_PENDING_ATTACHMENTS_MAX; i++) {
      await uploaded(ana, channel.id, `f${i}.txt`, "x")
    }
    const refused = await upload(ana, channel.id, "one-more.txt", "x")
    expect(refused.status).toBe(400)
    expect(JSON.stringify(await refused.json())).toContain("unsent files")
  })

  test("only the sender's own pending uploads to this conversation can be attached", async () => {
    const { t, ana, ben, workspaceId, channel } = await setup()
    const mine = await uploaded(ana, channel.id, "mine.txt", "mine")
    const bens = await uploaded(ben, channel.id, "bens.txt", "bens")
    const other = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
        name: "other",
        visibility: "private",
      })
    ).body.channel as { id: string }
    const elsewhere = await uploaded(ana, other.id, "elsewhere.txt", "x")

    for (const ids of [[bens.id], [elsewhere.id], [mine.id, crypto.randomUUID()]]) {
      const res = await send(ana, channel.id, { body: "x", attachmentIds: ids })
      expect(res.status).toBe(400)
    }
    // Nothing was sent, and Ana's file is still hers to send.
    expect(await messages(ana, channel.id)).toEqual([])
    const counter = await t.db
      .selectFrom("chatChannels")
      .select("messageCounter")
      .where("id", "=", channel.id)
      .executeTakeFirstOrThrow()
    expect(Number(counter.messageCounter)).toBe(0)
    expect((await send(ana, channel.id, { body: "", attachmentIds: [mine.id] })).status).toBe(201)
    // Sent once, it cannot go out again.
    expect((await send(ana, channel.id, { body: "again", attachmentIds: [mine.id] })).status).toBe(
      400,
    )
  })

  test("a retried send returns the first message with its files", async () => {
    const { ana, channel } = await setup()
    const file = await uploaded(ana, channel.id, "a.pdf", PDF)
    const body = { body: "", clientId: "c1", attachmentIds: [file.id] }
    const first = await send(ana, channel.id, body)
    expect(first.status).toBe(201)
    const again = await send(ana, channel.id, body)
    expect(again.status).toBe(200)
    expect(again.body.message).toEqual(first.body.message)
    expect(await messages(ana, channel.id)).toHaveLength(1)
  })

  test("serves images and PDFs inline, everything else as a download", async () => {
    const { ana, channel } = await setup()
    const png = await uploaded(ana, channel.id, "shot one.png", PNG)
    const pdf = await uploaded(ana, channel.id, "spec.pdf", PDF)
    const csv = await uploaded(ana, channel.id, "rows.csv", "a,b")
    const json = await uploaded(ana, channel.id, "data.json", "{}")

    const image = await ana.request(png.url)
    expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG)
    expect(Object.fromEntries(image.headers)).toMatchObject({
      "content-type": "image/png",
      "content-disposition": "inline; filename*=UTF-8''shot%20one.png",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=86400",
    })
    const forced = await ana.request(`${png.url}?download=1`)
    expect(forced.headers.get("content-disposition")).toStartWith("attachment;")

    const doc = await ana.request(pdf.url)
    expect(doc.headers.get("content-disposition")).toStartWith("inline;")
    expect(doc.headers.get("content-security-policy")).toBeNull()

    const sheet = await ana.request(csv.url)
    expect(await sheet.text()).toBe("a,b")
    expect(Object.fromEntries(sheet.headers)).toMatchObject({
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename*=UTF-8''rows.csv",
      "x-content-type-options": "nosniff",
    })
    expect(sheet.headers.get("content-security-policy")).toContain("sandbox")
    expect((await ana.request(json.url)).headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    )
    expect((await ana.request(`${csv.url}?download=yes`)).status).toBe(400)
  })

  test("leaving a private channel loses its files; unknown ids are not found", async () => {
    const { ana, ben, channel } = await setup()
    const file = await uploaded(ana, channel.id, "a.txt", "a")
    await send(ana, channel.id, { body: "", attachmentIds: [file.id] })
    expect((await ben.request(file.url)).status).toBe(200)
    expect((await ben.call("POST", `/api/chat/channels/${channel.id}/leave`)).status).toBe(204)
    expect((await ben.request(file.url)).status).toBe(404)
    expect((await ben.call("DELETE", file.url)).status).toBe(404)
    expect((await ana.request(`/api/chat/attachments/${crypto.randomUUID()}`)).status).toBe(404)
    expect((await ana.request("/api/chat/attachments/nope")).status).toBe(404)
  })

  test("removing files: pending by the uploader, sent by the author or an owner", async () => {
    const { t, owner, ownerId, ana, ben, channel } = await setup()
    const pending = await uploaded(ana, channel.id, "pending.txt", "pending bytes")
    expect((await ben.call("DELETE", pending.url)).status).toBe(404)
    expect((await ana.call("DELETE", pending.url)).status).toBe(204)
    expect((await ana.request(pending.url)).status).toBe(404)
    expect(await hasBlob(t, Buffer.from("pending bytes"))).toBe(false)

    // A message with two files and no text.
    const a = await uploaded(ana, channel.id, "a.txt", "a")
    const b = await uploaded(ana, channel.id, "b.txt", "b")
    await send(ana, channel.id, { body: "", attachmentIds: [a.id, b.id] })
    expect((await ben.call("DELETE", a.url)).status).toBe(403)
    // The owner is not in the private channel, so cannot see it.
    expect((await owner.call("DELETE", a.url)).status).toBe(404)
    await ana.call("POST", `/api/chat/channels/${channel.id}/members`, { userIds: [ownerId] })
    expect((await owner.call("DELETE", a.url)).status).toBe(204)
    expect(await messages(ana, channel.id)).toMatchObject([{ body: "", attachments: [b] }])
    // Its last file gone, a message with no text goes too.
    expect((await ana.call("DELETE", b.url)).status).toBe(204)
    expect(await messages(ana, channel.id)).toEqual([])

    // One with text stays.
    const c = await uploaded(ana, channel.id, "c.txt", "c")
    await send(ana, channel.id, { body: "see file", attachmentIds: [c.id] })
    expect((await ana.call("DELETE", c.url)).status).toBe(204)
    expect(await messages(ana, channel.id)).toMatchObject([{ body: "see file", attachments: [] }])
  })

  test("uploads never sent are swept after a day", async () => {
    const { t, ana, channel } = await setup()
    const old = await uploaded(ana, channel.id, "old.txt", "old bytes")
    const fresh = await uploaded(ana, channel.id, "fresh.txt", "fresh bytes")
    const sent = await uploaded(ana, channel.id, "sent.txt", "sent bytes")
    await send(ana, channel.id, { body: "", attachmentIds: [sent.id] })
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    await t.db
      .updateTable("chatAttachments")
      .set({ createdAt: dayAgo })
      .where("id", "in", [old.id, sent.id])
      .execute()

    expect(await sweepPendingAttachments(t.db)).toBe(1)
    expect((await ana.request(old.url)).status).toBe(404)
    expect(await hasBlob(t, Buffer.from("old bytes"))).toBe(false)
    expect((await ana.request(fresh.url)).status).toBe(200)
    expect((await ana.request(sent.url)).status).toBe(200)
    // A day on, the fresh one goes too.
    expect(await sweepPendingAttachments(t.db, new Date(Date.now() + 25 * 60 * 60 * 1000))).toBe(1)
    expect((await ana.request(fresh.url)).status).toBe(404)
  })

  test("deleting a message or channel frees its files' bytes unless an artifact shares them", async () => {
    const { t, owner, ana, workspaceId, project, channel } = await setup()
    const own = Buffer.from("only in chat")
    const file = await uploaded(ana, channel.id, "own.txt", own)
    const shot = await uploaded(ana, channel.id, "shot.png", PNG)
    const message = (await send(ana, channel.id, { body: "", attachmentIds: [file.id, shot.id] }))
      .body.message as { id: string }

    // The same screenshot attached to a task.
    const task = await owner.call("POST", `/api/projects/${project.id}/tasks`, { title: "T" })
    const form = new FormData()
    form.set("file", new File([PNG], "shot.png", { type: "image/png" }))
    const artifact = await owner.request(`/api/tasks/${task.body.task.id}/artifacts`, {
      method: "POST",
      body: form,
    })
    expect(artifact.status).toBe(201)
    expect(await blobCount(t)).toBe(2)

    expect((await ana.call("DELETE", `/api/chat/messages/${message.id}`)).status).toBe(204)
    expect(await t.db.selectFrom("chatAttachments").select("id").execute()).toEqual([])
    expect(await hasBlob(t, own)).toBe(false)
    expect(await hasBlob(t, PNG)).toBe(true)

    // A deleted channel takes its pending uploads too.
    const other = (
      await ana.call("POST", `/api/workspaces/${workspaceId}/chat/channels`, {
        name: "other",
        visibility: "public",
      })
    ).body.channel as { id: string }
    await uploaded(ana, other.id, "pending.txt", "pending in other")
    await send(ana, other.id, {
      body: "",
      attachmentIds: [(await uploaded(ana, other.id, "sent.txt", "sent in other")).id],
    })
    expect(await blobCount(t)).toBe(3)
    expect((await ana.call("DELETE", `/api/chat/channels/${other.id}`)).status).toBe(204)
    expect(await t.db.selectFrom("chatAttachments").select("id").execute()).toEqual([])
    expect(await blobCount(t)).toBe(1)
  })

  test("search finds messages by file name; the conversation list previews files", async () => {
    const { ana, ben, workspaceId, channel } = await setup()
    const report = await uploaded(ana, channel.id, "Q3 Report.pdf", PDF)
    const chart = await uploaded(ana, channel.id, "chart.png", PNG)
    await send(ana, channel.id, { body: "unrelated", attachmentIds: [report.id, chart.id] })
    await send(ana, channel.id, { body: "about the report" })

    const search = await ben.call(
      "GET",
      `/api/workspaces/${workspaceId}/chat/search?q=${encodeURIComponent("q3 rep")}`,
    )
    expect(search.body.results.map((r: { message: { body: string } }) => r.message.body)).toEqual([
      "unrelated",
    ])
    const both = await ben.call("GET", `/api/workspaces/${workspaceId}/chat/search?q=report`)
    expect(both.body.results).toHaveLength(2)

    const list = async () =>
      (await ben.call("GET", `/api/workspaces/${workspaceId}/chat`)).body.conversations[0]
        .lastMessage
    expect(await list()).toMatchObject({
      body: "about the report",
      attachmentCount: 0,
      firstAttachmentName: null,
    })
    const only = await uploaded(ana, channel.id, "notes.md", "# n")
    await send(ana, channel.id, { body: "", attachmentIds: [only.id] })
    expect(await list()).toMatchObject({
      body: "",
      attachmentCount: 1,
      firstAttachmentName: "notes.md",
    })
  })
})
