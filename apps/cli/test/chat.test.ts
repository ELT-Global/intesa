import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { loginAs, removeSandboxes, sandbox, startServer, type TestServer, world } from "./helpers"

let server: TestServer
beforeAll(async () => {
  server = await startServer()
})
afterAll(() => {
  server.stop()
  removeSandboxes()
})

// Alan Owner owns workspace "Acme"; Mei and Una are members with their own CLI sandboxes.
// `general` is Alan's public channel with Mei in it.
async function setup() {
  const w = await world(server)
  const person = async (name: string) => {
    const p = await w.addPerson(name)
    const box = sandbox(server.url)
    const { session } = await loginAs(box, server, p.email)
    return { ...p, box, session }
  }
  const mei = await person("Mei Chen")
  const una = await person("Una Ito")
  const created = await w.box.run([
    "channel",
    "create",
    "general",
    "-D",
    "Everything",
    "-m",
    mei.email,
    "--json",
  ])
  expect(created.exitCode, created.stderr).toBe(0)
  const general = created.json() as { id: string; url: string }
  // Sends as someone straight through the API.
  const post = async (session: typeof w.session, channelId: string, body: string) => {
    const res = await session.call("POST", `/api/chat/channels/${channelId}/messages`, { body })
    if (res.status !== 201) throw new Error(`send failed: ${JSON.stringify(res.body)}`)
    return res.body.message as { id: string; seq: number; body: string }
  }
  const chatUrl = (channelId: string, seq?: number) =>
    `${server.url}/w/${w.workspace.slug}/chat/${channelId}${seq === undefined ? "" : `?at=${seq}`}`
  return { ...w, mei, una, general, post, chatUrl }
}

describe("chat send and conversation names", () => {
  test("names a channel as name, #name, id or link, and a person as their direct conversation", async () => {
    const { box, general, mei, chatUrl } = await setup()
    for (const ref of ["general", "#general", "GENERAL", general.id, general.url]) {
      const r = await box.run(["chat", "send", ref, `to ${ref}`, "--json"])
      expect(r.exitCode, `${ref}: ${r.stderr}`).toBe(0)
      expect(r.json().channelId).toBe(general.id)
    }
    expect(general.url).toBe(chatUrl(general.id))

    const dm = await box.run(["chat", "send", `@${mei.email}`, "-b", "hello Mei", "--json"])
    expect(dm.exitCode, dm.stderr).toBe(0)
    expect(dm.stderr).toContain("Sent to Mei Chen")
    const message = dm.json()
    expect(message).toMatchObject({ seq: 1, body: "hello Mei", author: { name: "Alan Owner" } })
    expect(message.url).toBe(chatUrl(message.channelId, 1))
    // The same conversation next time, by name or email alike.
    const again = await box.run(["chat", "send", "@Mei Chen", "again", "--json"])
    expect(again.json()).toMatchObject({ channelId: message.channelId, seq: 2 })

    const list = (await box.run(["chat", "list", "--json"])).json()
    expect(list.map((c: { title: string }) => c.title).sort()).toEqual(["#general", "Mei Chen"])
    expect(list.find((c: { title: string }) => c.title === "Mei Chen").url).toBe(
      chatUrl(message.channelId),
    )

    const unknown = await box.run(["chat", "send", "random", "hi"])
    expect(unknown.exitCode).toBe(5)
    expect(unknown.stderr).toContain("no channel #random")
    // Reading a direct conversation never starts one.
    const una = await box.run(["chat", "view", "@una"])
    expect(una.exitCode).not.toBe(0)
  })

  test("rewrites mentions into user ids and refuses an unknown person before sending", async () => {
    const { box, me, mei, general, addTask, session } = await setup()
    const task = await addTask({ title: "Login" })
    const r = await box.run([
      "chat",
      "send",
      "general",
      `<@${mei.email}> and <@me>, see ${task.key}; \`<@literal>\` stays`,
      "--json",
    ])
    expect(r.exitCode, r.stderr).toBe(0)
    const message = r.json()
    expect(message.body).toBe(`<@${mei.id}> and <@${me}>, see ${task.key}; \`<@literal>\` stays`)
    expect(message.mentions.sort()).toEqual([mei.id, me].sort())
    expect(message.tasks.map((t: { key: string }) => t.key)).toEqual([task.key])

    const byName = await box.run(["chat", "send", "general", "hi <@Mei Chen>", "--json"])
    expect(byName.json().body).toBe(`hi <@${mei.id}>`)

    const bad = await box.run(["chat", "send", "general", "hi <@nobody@example.com>"])
    expect(bad.exitCode).toBe(2)
    expect(bad.stderr).toContain("<@nobody@example.com>")
    const listed = await session.call("GET", `/api/chat/channels/${general.id}/messages`)
    expect(listed.body.messages).toHaveLength(2)

    // Nothing to send, or the text twice over.
    expect((await box.run(["chat", "send", "general"])).exitCode).toBe(2)
    expect((await box.run(["chat", "send", "general", "x", "-b", "y"])).exitCode).toBe(2)
  })

  test("reads the message from a file or stdin", async () => {
    const { box } = await setup()
    writeFileSync(join(box.root, "work", "note.md"), "# Notes\n\n- one\n")
    const file = await box.run(["chat", "send", "general", "-F", "note.md", "--json"])
    expect(file.json().body).toBe("# Notes\n\n- one\n")
    const stdin = await box.run(["chat", "send", "general", "-F", "-", "--json"], {
      stdin: "from stdin",
    })
    expect(stdin.json().body).toBe("from stdin")
  })

  test("a channel you are not in says how to join it", async () => {
    const { una } = await setup()
    const r = await una.box.run(["chat", "send", "general", "hi"])
    expect(r.exitCode).toBe(7)
    expect(r.stderr).toContain("intesa channel join general")
  })
})

describe("chat view", () => {
  test("shows mentions as names, pages by seq and marks nothing read", async () => {
    const { box, mei, general, post, session } = await setup()
    await post(session, general.id, `hey <@${mei.id}>, **bold** move`)
    for (const n of [2, 3, 4, 5]) await post(session, general.id, `message ${n}`)

    const text = await box.run(["chat", "view", "general", "-n", "5"])
    expect(text.exitCode, text.stderr).toBe(0)
    expect(text.stdout).toContain("#general")
    expect(text.stdout).toContain("Everything")
    expect(text.stdout).toContain("hey @Mei Chen, **bold** move")
    expect(text.stdout).not.toContain("<@")

    const seqs = async (...args: string[]) =>
      (await box.run(["chat", "view", "general", ...args, "--json"]))
        .json()
        .map((m: { seq: number }) => m.seq)
    expect(await seqs("-n", "2")).toEqual([4, 5])
    expect(await seqs("-n", "2", "--before", "4")).toEqual([2, 3])
    expect(await seqs("-n", "1", "--after", "3")).toEqual([4])
    expect((await box.run(["chat", "view", "general", "-n", "101"])).exitCode).toBe(2)
    const older = await box.run(["chat", "view", "general", "-n", "2"])
    expect(older.stdout).toContain(`--before 4`)

    // Mei has read nothing, and viewing changes that for no one.
    await mei.box.run(["chat", "view", "general"])
    const meis = (await mei.box.run(["chat", "list", "--json"])).json()
    expect(meis.find((c: { title: string }) => c.title === "#general")).toMatchObject({
      unread: 5,
      mentions: 1,
    })
  })
})

describe("chat edit and delete", () => {
  test("edits your own messages and deletes with --yes; others' are refused", async () => {
    const { box, mei, general, post, session, chatUrl } = await setup()
    const mine = await post(session, general.id, "frist")
    const theirs = await post(mei.session, general.id, "Mei's")

    const edited = await box.run(["chat", "edit", mine.id, "first <@me>", "--json"])
    expect(edited.exitCode, edited.stderr).toBe(0)
    expect(edited.json().body).toMatch(/^first <@[0-9a-f-]{36}>$/)
    expect(edited.json().editedAt).not.toBeNull()

    const notMine = await mei.box.run(["chat", "edit", mine.id, "-b", "hijack"])
    expect(notMine.exitCode).toBe(7)
    expect(notMine.stderr).toContain("only edit messages you sent")
    const meiDelete = await mei.box.run(["chat", "delete", mine.id, "--yes"])
    expect(meiDelete.exitCode).toBe(7)

    // Not interactive: deleting needs --yes.
    expect((await box.run(["chat", "delete", mine.id])).exitCode).toBe(2)
    // A link names a message too; a workspace owner may delete anyone's.
    const byLink = await box.run(["chat", "delete", chatUrl(general.id, theirs.seq), "--yes"])
    expect(byLink.exitCode, byLink.stderr).toBe(0)
    const gone = await box.run(["chat", "delete", mine.id, "--yes", "--json"])
    expect(gone.json()).toEqual({ id: mine.id, deleted: true })
    const left = await session.call("GET", `/api/chat/channels/${general.id}/messages`)
    expect(left.body.messages).toEqual([])

    const conversationLink = await box.run(["chat", "delete", chatUrl(general.id), "--yes"])
    expect(conversationLink.exitCode).toBe(2)
  })
})

describe("chat mark-read and list", () => {
  test("marks a conversation read for the one who runs it, again and again", async () => {
    const { mei, general, post, session } = await setup()
    await post(session, general.id, "one")
    await post(session, general.id, "two")
    const unread = async () =>
      (await mei.box.run(["chat", "list", "--unread", "--json"]))
        .json()
        .map((c: { title: string; unread: number }) => [c.title, c.unread])
    expect(await unread()).toEqual([["#general", 2]])
    const marked = await mei.box.run(["chat", "mark-read", "general", "--json"])
    expect(marked.exitCode, marked.stderr).toBe(0)
    expect(marked.json()).toMatchObject({ id: general.id, title: "#general", lastReadSeq: 2 })
    expect(await unread()).toEqual([])
    expect((await mei.box.run(["chat", "mark-read", "general"])).exitCode).toBe(0)

    const text = await mei.box.run(["chat", "list"])
    expect(text.stdout).toContain("Alan Owner: two")
  })
})

describe("chat search", () => {
  test("finds messages everywhere or --in one conversation", async () => {
    const { box, mei, general, post, session } = await setup()
    await post(session, general.id, "deploy at noon")
    await box.run(["chat", "send", `@${mei.email}`, "deploy went fine"])
    const all = (await box.run(["chat", "search", "DEPLOY", "--json"])).json()
    expect(all.map((h: { conversation: string }) => h.conversation).sort()).toEqual([
      "#general",
      "Mei Chen",
    ])
    expect(all[0].url).toContain("?at=")
    const one = (await box.run(["chat", "search", "deploy", "--in", "general", "--json"])).json()
    expect(one.map((h: { body: string }) => h.body)).toEqual(["deploy at noon"])
    const text = await box.run(["chat", "search", "noon"])
    expect(text.stdout).toContain("#general\tAlan Owner")
  })
})

describe("channel", () => {
  test("create, list, view, edit, join and leave", async () => {
    const { box, una } = await setup()
    const created = await box.run([
      "channel",
      "create",
      "Design Review",
      "--private",
      "-m",
      una.email,
      "--json",
    ])
    expect(created.exitCode, created.stderr).toBe(0)
    expect(created.json()).toMatchObject({
      name: "design-review",
      visibility: "private",
      memberCount: 2,
      joined: true,
    })
    expect((await box.run(["channel", "create", "bad name!"])).exitCode).toBe(8)
    expect((await box.run(["channel", "create", "general"])).exitCode).toBe(6)

    const viewed = (await box.run(["channel", "view", "design-review", "--json"])).json()
    expect(viewed.canManage).toBe(true)
    expect(viewed.members.map((m: { name: string }) => m.name)).toEqual(["Alan Owner", "Una Ito"])

    const edited = await box.run([
      "channel",
      "edit",
      "design-review",
      "--name",
      "reviews",
      "--public",
      "-D",
      "Open",
      "--json",
    ])
    expect(edited.json()).toMatchObject({
      name: "reviews",
      visibility: "public",
      description: "Open",
    })
    expect((await box.run(["channel", "edit", "reviews", "--public", "--private"])).exitCode).toBe(
      2,
    )
    expect((await box.run(["channel", "edit", "reviews"])).exitCode).toBe(2)
    const cleared = await box.run(["channel", "edit", "reviews", "--no-description", "--json"])
    expect(cleared.json().description).toBeNull()

    // Una sees the public general without being in it, joins it (twice is fine) and leaves.
    const listed = (await una.box.run(["channel", "list", "--json"])).json()
    expect(listed.map((c: { name: string; joined: boolean }) => [c.name, c.joined])).toEqual([
      ["general", false],
      ["reviews", true],
    ])
    expect((await una.box.run(["channel", "join", "general", "--json"])).json().joined).toBe(true)
    expect((await una.box.run(["channel", "join", "general"])).exitCode).toBe(0)
    expect((await una.box.run(["chat", "send", "general", "hi all"])).exitCode).toBe(0)
    expect((await una.box.run(["channel", "leave", "general", "--json"])).json().joined).toBe(false)
    expect((await una.box.run(["channel", "leave", "general"])).exitCode).toBe(0)
    // A direct conversation is not a channel.
    const dm = await box.run(["chat", "send", `@${una.email}`, "hi", "--json"])
    const notChannel = await box.run(["channel", "view", dm.json().channelId])
    expect(notChannel.exitCode).toBe(2)
  })

  test("private channels are invite only; managing is for the creator and owners", async () => {
    const { box, mei, una, general } = await setup()
    await box.run(["channel", "create", "leads", "--private", "-m", mei.email])
    // Invisible to Una, so she can neither see nor join it.
    expect((await una.box.run(["channel", "join", "leads"])).exitCode).toBe(5)
    // Anyone in it may invite; only Alan (creator and owner) may remove others or delete it.
    const invited = await mei.box.run(["channel", "invite", "leads", una.email, "--json"])
    expect(invited.exitCode, invited.stderr).toBe(0)
    expect(invited.json().members.map((m: { name: string }) => m.name)).toContain("Una Ito")
    const kick = await mei.box.run(["channel", "remove", "leads", una.email, "--yes"])
    expect(kick.exitCode).toBe(7)
    expect((await box.run(["channel", "remove", "leads", una.email])).exitCode).toBe(2)
    const removed = await box.run(["channel", "remove", "leads", una.email, "--yes", "--json"])
    expect(removed.json()).toMatchObject({ id: una.id, name: "Una Ito", deleted: true })
    expect((await una.box.run(["channel", "view", "leads"])).exitCode).toBe(5)

    const meiDelete = await mei.box.run(["channel", "delete", "leads", "--yes"])
    expect(meiDelete.exitCode).toBe(7)
    expect(meiDelete.stderr).toContain("creator or a workspace owner")
    const deleted = await box.run(["channel", "delete", "leads", "--yes", "--json"])
    expect(deleted.json()).toMatchObject({ name: "leads", deleted: true })
    expect((await box.run(["channel", "view", general.id])).exitCode).toBe(0)
    expect((await box.run(["channel", "view", "leads"])).exitCode).toBe(5)
  })
})

// --- Files and pins -------------------------------------------------------------------------

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

type Attachment = { id: string; name: string; mimeType: string; size: number; url: string }
type Sent = {
  id: string
  seq: number
  body: string
  url: string
  attachments: Attachment[]
  pinned: { at: string; by: { name: string } | null } | null
}

// Files in the sandbox's working directory, where the CLI runs.
function files(box: { root: string }, entries: Record<string, string | Buffer>) {
  for (const [name, content] of Object.entries(entries)) {
    writeFileSync(join(box.root, "work", name), content)
  }
}

// Uploads not sent yet, in a conversation.
const pending = async (channelId: string) =>
  (
    await server.db
      .selectFrom("chatAttachments")
      .select("id")
      .where("channelId", "=", channelId)
      .where("messageId", "is", null)
      .execute()
  ).length

type Session = Awaited<ReturnType<typeof setup>>["session"]
const messagesIn = async (session: Session, channelId: string) =>
  (await session.call("GET", `/api/chat/channels/${channelId}/messages`)).body.messages as Sent[]

describe("chat send --attach", () => {
  test("sends files with text or alone, checking every file before uploading any", async () => {
    const { box, general, session } = await setup()
    files(box, { "note.txt": "hello", "shot.png": PNG, "tool.exe": "MZ", "empty.txt": "" })

    const both = await box.run([
      "chat",
      "send",
      "general",
      "see files",
      "-A",
      "note.txt",
      "--attach",
      "shot.png",
      "--json",
    ])
    expect(both.exitCode, both.stderr).toBe(0)
    const sent = both.json() as Sent
    expect(sent.body).toBe("see files")
    expect(sent.attachments.map((a) => [a.name, a.mimeType, a.size])).toEqual([
      ["note.txt", "text/plain", 5],
      ["shot.png", "image/png", PNG.length],
    ])
    for (const a of sent.attachments) {
      expect(a.url).toBe(`${server.url}/api/chat/attachments/${a.id}`)
    }

    const alone = await box.run(["chat", "send", "general", "-A", "note.txt", "--json"])
    expect(alone.exitCode, alone.stderr).toBe(0)
    expect(alone.json()).toMatchObject({ body: "", attachments: [{ name: "note.txt" }] })

    // One bad file stops the send before anything is uploaded.
    const bad = await box.run(["chat", "send", "general", "hi", "-A", "note.txt", "-A", "tool.exe"])
    expect(bad.exitCode).toBe(8)
    expect(bad.stderr).toContain("tool.exe: chat does not take .exe files")
    expect(bad.stderr).toContain("png, jpg")
    expect((await box.run(["chat", "send", "general", "-A", "empty.txt"])).exitCode).toBe(8)
    expect((await box.run(["chat", "send", "general", "-A", "missing.txt"])).exitCode).toBe(2)
    const eleven = Array.from({ length: 11 }, () => ["-A", "note.txt"]).flat()
    const tooMany = await box.run(["chat", "send", "general", "hi", ...eleven])
    expect(tooMany.exitCode).toBe(8)
    expect(tooMany.stderr).toContain("at most 10 files")
    // --dry-run shows the first upload and sends nothing.
    const dry = await box.run(["chat", "send", "general", "hi", "-A", "note.txt", "--dry-run"])
    expect(dry.exitCode, dry.stderr).toBe(0)
    expect(dry.json()).toMatchObject({
      method: "POST",
      path: `/api/chat/channels/${general.id}/attachments`,
      body: { file: { name: "note.txt", size: 5 } },
    })
    expect(await pending(general.id)).toBe(0)
    expect(await messagesIn(session, general.id)).toHaveLength(2)
  })

  test("a failed upload or send takes back the files already uploaded", async () => {
    const { box, general, session } = await setup()
    // The server checks the bytes: this is no PNG.
    files(box, { "note.txt": "hello", "fake.png": "not an image" })
    const upload = await box.run([
      "chat",
      "send",
      "general",
      "hi",
      "-A",
      "note.txt",
      "-A",
      "fake.png",
    ])
    expect(upload.exitCode).toBe(8)
    expect(upload.stderr).toContain("fake.png:")
    // Too long a message is refused by the server only after the upload.
    const long = "x".repeat(8001)
    const send = await box.run(["chat", "send", "general", long, "-A", "note.txt"])
    expect(send.exitCode).toBe(8)
    expect(await pending(general.id)).toBe(0)
    expect(await messagesIn(session, general.id)).toEqual([])
  })
})

describe("chat files and pins in text output", () => {
  test("view, list and search show files and pins", async () => {
    const { box, mei } = await setup()
    files(box, { "note.txt": "hello", "shot.png": PNG })
    const sent = (
      await box.run([
        "chat",
        "send",
        "general",
        "see files",
        "-A",
        "note.txt",
        "-A",
        "shot.png",
        "--json",
      ])
    ).json() as Sent
    const pinned = await mei.box.run(["chat", "pin", sent.url])
    expect(pinned.exitCode, pinned.stderr).toBe(0)

    const view = await box.run(["chat", "view", "general"])
    expect(view.stdout).toContain("1 pinned")
    expect(view.stdout).toContain("  see files\n  📎 note.txt (5 B)\n")
    expect(view.stdout).toContain(`  📎 shot.png (image, ${PNG.length} B)\n`)
    expect(view.stdout).toMatch(/ {2}📌 pinned by Mei Chen \d{4}-/)
    const json = (
      await box.run(["chat", "view", "general", "--json", "--fields", "attachments,pinned"])
    ).json()
    expect(json[0].attachments).toHaveLength(2)
    expect(json[0].pinned.by.name).toBe("Mei Chen")

    const search = await box.run(["chat", "search", "see"])
    expect(search.stdout).toContain("📌 see files 📎 note.txt (+1)")

    await box.run(["chat", "send", "general", "-A", "shot.png"])
    const list = await box.run(["chat", "list"])
    expect(list.stdout).toContain("Alan Owner: 📎 shot.png")
    const one = (
      await box.run(["chat", "list", "--json", "--fields", "pinCount,lastMessage"])
    ).json()
    expect(one[0]).toMatchObject({
      pinCount: 1,
      lastMessage: { body: "", attachmentCount: 1, firstAttachmentName: "shot.png" },
    })
  })
})

describe("chat pin, unpin and pins", () => {
  test("pins idempotently, lists the most recent pin first, and needs a member", async () => {
    const { box, mei, una, general, post, session } = await setup()
    const first = await post(session, general.id, "first")
    const second = await post(mei.session, general.id, "second")

    const a = await box.run(["chat", "pin", first.id, "--json"])
    expect(a.exitCode, a.stderr).toBe(0)
    const at = a.json().pinned.at
    expect(a.json().pinned.by.name).toBe("Alan Owner")
    await Bun.sleep(5)
    expect((await mei.box.run(["chat", "pin", second.id])).exitCode).toBe(0)
    // Pinning again keeps who and when.
    const again = await mei.box.run(["chat", "pin", first.id, "--json"])
    expect(again.json().pinned).toMatchObject({ at, by: { name: "Alan Owner" } })

    const pins = (await box.run(["chat", "pins", "general", "--json"])).json() as Sent[]
    expect(pins.map((m) => m.body)).toEqual(["second", "first"])
    expect(pins[0]?.url).toContain(`?at=${second.seq}`)
    const text = await box.run(["chat", "pins", "#general"])
    expect(text.stdout).toContain("Pinned in #general")
    expect(text.stdout).toContain("📌 pinned by Mei Chen")

    // Una is not in the channel.
    const outsider = await una.box.run(["chat", "pin", second.id])
    expect(outsider.exitCode).toBe(7)
    expect(outsider.stderr).toContain("intesa channel join")

    const off = await box.run(["chat", "unpin", second.id, "--json"])
    expect(off.json().pinned).toBeNull()
    expect((await box.run(["chat", "unpin", second.id])).exitCode).toBe(0)
    const left = (await box.run(["chat", "pins", "general", "--json"])).json() as Sent[]
    expect(left.map((m) => m.body)).toEqual(["first"])
    await box.run(["chat", "unpin", first.id])
    const none = await box.run(["chat", "pins", "general"])
    expect(none.stdout).toContain("Nothing is pinned.")
  })
})

describe("chat download", () => {
  test("saves a message's files, never over a file without --force", async () => {
    const { box, general, post, session } = await setup()
    files(box, { "note.txt": "hello", "shot.png": PNG })
    const sent = (
      await box.run(["chat", "send", "general", "-A", "note.txt", "-A", "shot.png", "--json"])
    ).json() as Sent
    const work = join(box.root, "work")

    // Into a new directory, by link.
    const all = await box.run(["chat", "download", sent.url, "-o", "out", "--json"])
    expect(all.exitCode, all.stderr).toBe(0)
    expect(all.json().map((f: { name: string }) => f.name)).toEqual(["note.txt", "shot.png"])
    expect(readFileSync(join(work, "out", "note.txt"), "utf8")).toBe("hello")
    expect(readFileSync(join(work, "out", "shot.png"))).toEqual(PNG)

    // Nothing is replaced, not even the files that do not exist yet, without --force.
    writeFileSync(join(work, "out", "note.txt"), "mine")
    rmSync(join(work, "out", "shot.png"))
    const clash = await box.run(["chat", "download", sent.url, "-o", "out"])
    expect(clash.exitCode).toBe(6)
    expect(clash.stderr).toContain("note.txt")
    expect(existsSync(join(work, "out", "shot.png"))).toBe(false)
    expect((await box.run(["chat", "download", sent.url, "-o", "out", "--force"])).exitCode).toBe(0)
    expect(readFileSync(join(work, "out", "note.txt"), "utf8")).toBe("hello")

    // One file: to stdout, or to a path of its own; by name or by attachment id. A message
    // id is found too.
    const out = await box.run(["chat", "download", sent.id, "--name", "NOTE.TXT", "-o", "-"])
    expect(out.exitCode, out.stderr).toBe(0)
    expect(out.stdout).toBe("hello")
    expect((await box.run(["chat", "download", sent.url, "-o", "-"])).exitCode).toBe(2)
    const shot = sent.attachments[1] as Attachment
    const byId = await box.run(["chat", "download", sent.url, "--id", shot.id, "-o", "pic.png"])
    expect(byId.exitCode, byId.stderr).toBe(0)
    expect(readFileSync(join(work, "pic.png"))).toEqual(PNG)
    expect((await box.run(["chat", "download", sent.url, "--name", "x.pdf"])).exitCode).toBe(5)

    // Two files of one name are both kept.
    const twice = (
      await box.run(["chat", "send", "general", "-A", "note.txt", "-A", "note.txt", "--json"])
    ).json() as Sent
    const both = await box.run(["chat", "download", twice.url, "-o", "twice", "--json"])
    expect(both.json().map((f: { path: string }) => f.path.split(/[\\/]/).at(-1))).toEqual([
      "note.txt",
      "note (2).txt",
    ])

    const plain = await post(session, general.id, "no files")
    expect((await box.run(["chat", "download", plain.id])).exitCode).toBe(5)
  })
})

describe("chat detach", () => {
  test("removes a file for its author or an owner, and a message left with nothing", async () => {
    const { box, mei, general, session } = await setup()
    files(box, { "note.txt": "hello", "shot.png": PNG })
    files(mei.box, { "mine.txt": "Mei's" })
    const sent = (
      await box.run([
        "chat",
        "send",
        "general",
        "files",
        "-A",
        "note.txt",
        "-A",
        "shot.png",
        "--json",
      ])
    ).json() as Sent

    const notAuthor = await mei.box.run(["chat", "detach", sent.url, "note.txt", "--yes"])
    expect(notAuthor.exitCode).toBe(7)
    expect(notAuthor.stderr).toContain("author or a workspace owner")
    // Not interactive: removing needs --yes.
    expect((await box.run(["chat", "detach", sent.url, "note.txt"])).exitCode).toBe(2)
    const removed = await box.run(["chat", "detach", sent.id, "note.txt", "--yes", "--json"])
    expect(removed.exitCode, removed.stderr).toBe(0)
    expect(removed.json()).toMatchObject({ name: "note.txt", deleted: true, messageDeleted: false })
    const kept = (await messagesIn(session, general.id)).find((m) => m.id === sent.id)
    expect(kept?.attachments.map((a) => a.name)).toEqual(["shot.png"])

    // Mei's message is only a file: Alan, a workspace owner, removes it by id, and the
    // message goes with it.
    const hers = (
      await mei.box.run(["chat", "send", "general", "-A", "mine.txt", "--json"])
    ).json() as Sent
    const file = hers.attachments[0] as Attachment
    const gone = await box.run(["chat", "detach", hers.url, file.id, "--yes", "--json"])
    expect(gone.exitCode, gone.stderr).toBe(0)
    expect(gone.json()).toMatchObject({ id: file.id, messageDeleted: true })
    expect(gone.stderr).toContain("and the message")
    expect((await messagesIn(session, general.id)).map((m) => m.id)).toEqual([sent.id])
  })
})

describe("chat edit on a message with files", () => {
  test("may clear the text of a message with files, not of one without", async () => {
    const { box, general, post, session } = await setup()
    files(box, { "note.txt": "hello" })
    const sent = (
      await box.run(["chat", "send", "general", "caption", "-A", "note.txt", "--json"])
    ).json() as Sent
    const cleared = await box.run(["chat", "edit", sent.id, "-b", "", "--json"])
    expect(cleared.exitCode, cleared.stderr).toBe(0)
    expect(cleared.json()).toMatchObject({ body: "", attachments: [{ name: "note.txt" }] })

    const plain = await post(session, general.id, "text only")
    const refused = await box.run(["chat", "edit", plain.id, "-b", ""])
    expect(refused.exitCode).toBe(8)
    expect(refused.stderr).toContain("Only a message with files")
    // Still nothing to send without any text argument at all.
    expect((await box.run(["chat", "edit", plain.id])).exitCode).toBe(2)
  })
})

const PRELOAD = resolve(import.meta.dir, "sigint-preload.ts")

describe("chat watch", () => {
  test("prints messages from others as they arrive, as NDJSON, and stops at --limit", async () => {
    const { box, mei, general, post, session, chatUrl } = await setup()
    const watch = box.start(["chat", "watch", "general", "--no-mine", "-n", "1", "--json"])
    await watch.waitForStderr(/Watching #general/)
    // Your own message is left out; Mei's is the one.
    await post(session, general.id, "from me")
    await post(mei.session, general.id, `hi <@${mei.id}>`)
    expect(await watch.exited).toBe(0)
    const lines = watch.stdout().trim().split("\n")
    expect(lines).toHaveLength(1)
    const event = JSON.parse(lines[0] as string)
    expect(event).toMatchObject({
      type: "message.created",
      conversation: "#general",
      message: { seq: 2, author: { name: "Mei Chen" }, url: chatUrl(general.id, 2) },
    })
  })

  test("runs until Ctrl+C, showing names for mentions", async () => {
    const { box, mei, general, post } = await setup()
    const press = join(box.root, "press")
    const watch = box.start(["chat", "watch"], {
      bunArgs: ["--preload", PRELOAD],
      env: { INTESA_TEST_SIGINT_FILE: press },
    })
    await watch.waitForStderr(/Watching your conversations/)
    await post(mei.session, general.id, `ping <@${mei.id}>`)
    for (let i = 0; i < 200 && !watch.stdout().includes("ping"); i++) await Bun.sleep(25)
    expect(watch.stdout()).toContain("#general  Mei Chen")
    expect(watch.stdout()).toContain("ping @Mei Chen")
    writeFileSync(press, "")
    expect(await watch.exited).toBe(3)
  })
})
