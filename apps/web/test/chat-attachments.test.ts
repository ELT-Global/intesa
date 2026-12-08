import { describe, expect, test } from "bun:test"
import type { ChatAttachment, ChatChannelSummary, ChatMessage } from "@intesa/api/schemas"
import { QueryClient } from "@tanstack/react-query"
import { chatKeys } from "../src/lib/chat/api"
import {
  checkFiles,
  fileProblem,
  fileSize,
  filesLabel,
  matchingFiles,
  messagePreview,
  namePasted,
  pastedFileName,
  pastedFiles,
  previewOfMessage,
} from "../src/lib/chat/attachments"
import { applyDeleted, applyUpdated } from "../src/lib/chat/cache"
import { parseDraft } from "../src/lib/chat/drafts"
import { newEntry, parseOutbox, withoutMissing } from "../src/lib/chat/outbox"
import { withEditedMessage, withMessage, withPinChange } from "../src/lib/chat/summaries"

const file = (id: string, name: string, extra: Partial<ChatAttachment> = {}): ChatAttachment => ({
  id,
  name,
  mimeType: name.endsWith(".png") ? "image/png" : "application/pdf",
  size: 2048,
  url: `/api/chat/attachments/${id}`,
  ...extra,
})

const message = (seq: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${seq}`,
  channelId: "c1",
  seq,
  body: `message ${seq}`,
  clientId: null,
  author: { id: "ann", name: "Ann", avatarUrl: null },
  createdAt: new Date(2026, 0, 1, 10, seq).toISOString(),
  editedAt: null,
  mentions: [],
  tasks: [],
  embeds: [],
  attachments: [],
  pinned: null,
  ...extra,
})

const pinnedAt = (at: string) => ({ at, by: { id: "bea", name: "Bea", avatarUrl: null } })

describe("pasted files", () => {
  const at = new Date(2026, 11, 7, 14, 30)

  test("pasted images are named by when they were pasted, by their type", () => {
    expect(pastedFileName("image/png", at)).toBe("pasted-2026-12-07-1430.png")
    expect(pastedFileName("image/jpeg", at)).toBe("pasted-2026-12-07-1430.jpg")
    expect(pastedFileName("application/pdf", at)).toBeNull()
  })

  test("clipboard names are replaced, real file names kept", () => {
    const named = (name: string, type = "image/png") =>
      namePasted(new File(["x"], name, { type }), at)
    expect(named("image.png").name).toBe("pasted-2026-12-07-1430.png")
    expect(named("").name).toBe("pasted-2026-12-07-1430.png")
    expect(named("image.jpg", "image/jpeg").name).toBe("pasted-2026-12-07-1430.jpg")
    expect(named("diagram.png").name).toBe("diagram.png")
    expect(named("image.png").type).toBe("image/png")
  })

  test("text on the clipboard wins over the picture that comes with it", () => {
    const image = new File(["x"], "image.png", { type: "image/png" })
    const clipboard = (text: string) => ({ getData: () => text, files: [image] })
    expect(pastedFiles(clipboard("a cell"), at)).toEqual([])
    expect(pastedFiles(clipboard(""), at).map((f) => f.name)).toEqual([
      "pasted-2026-12-07-1430.png",
    ])
    expect(pastedFiles({ getData: () => "", files: [] }, at)).toEqual([])
  })
})

describe("checking files before upload", () => {
  test("type and size are checked, naming the file", () => {
    expect(fileProblem({ name: "notes.md", size: 10 })).toBeNull()
    expect(fileProblem({ name: "setup.exe", size: 10 })).toContain("setup.exe")
    expect(fileProblem({ name: "drawing.svg", size: 10 })).toContain("can't be attached")
    expect(fileProblem({ name: "huge.zip", size: 11 * 1024 * 1024 })).toBe(
      "huge.zip is larger than 10 MB.",
    )
    expect(fileProblem({ name: "empty.txt", size: 0 })).toBe("empty.txt is empty.")
    // Videos may be larger.
    expect(fileProblem({ name: "demo.mp4", size: 20 * 1024 * 1024 })).toBeNull()
    expect(fileProblem({ name: "demo.webm", size: 26 * 1024 * 1024 })).toBe(
      "demo.webm is larger than 25 MB.",
    )
  })

  test("at most ten files to a message, counting those already attached", () => {
    const files = Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, size: 1 }))
    const some = checkFiles(files, 7)
    expect(some.accepted.map((f) => f.name)).toEqual(["f0.txt", "f1.txt", "f2.txt"])
    expect(some.errors).toEqual(["A message can carry up to 10 files; f3.txt left out."])
    const none = checkFiles(files, 10)
    expect(none.accepted).toEqual([])
    expect(none.errors[0]).toContain("f0.txt and 3 more")
  })

  test("refused files do not use up the allowance", () => {
    const result = checkFiles(
      [
        { name: "bad.exe", size: 1 },
        { name: "ok.png", size: 1 },
      ],
      9,
    )
    expect(result.accepted.map((f) => f.name)).toEqual(["ok.png"])
    expect(result.errors).toHaveLength(1)
  })

  test("sizes read as people say them", () => {
    expect(fileSize(512)).toBe("512 B")
    expect(fileSize(1536)).toBe("1.5 KB")
    expect(fileSize(10 * 1024 * 1024)).toBe("10 MB")
  })
})

describe("previews of messages with files", () => {
  const nameOf = () => undefined

  test("text wins; files stand in when there is none", () => {
    expect(filesLabel(0, null)).toBe("")
    expect(filesLabel(1, "plan.pdf")).toBe("📎 plan.pdf")
    expect(filesLabel(3, "plan.pdf")).toBe("📎 plan.pdf and 2 more")
    expect(messagePreview("**hi**", { count: 2, firstName: "a.png" }, nameOf)).toBe("hi")
    expect(messagePreview("", { count: 2, firstName: "a.png" }, nameOf)).toBe("📎 a.png and 1 more")
    expect(
      previewOfMessage(message(1, { body: "", attachments: [file("a", "a.png")] }), nameOf),
    ).toBe("📎 a.png")
  })

  test("search shows the files whose names match", () => {
    const files = [file("a", "Roadmap.pdf"), file("b", "photo.png")]
    expect(matchingFiles(files, "road").map((f) => f.id)).toEqual(["a"])
    expect(matchingFiles(files, "  ")).toEqual([])
  })

  test("the conversation preview follows the newest message's files", () => {
    const summary = {
      id: "c1",
      lastSeq: 1,
      lastReadSeq: 1,
      unread: 0,
      mentions: 0,
      lastMessage: null,
    } as unknown as ChatChannelSummary
    const data = { conversations: [summary], online: [] }
    const sent = message(2, { body: "", attachments: [file("a", "a.png"), file("b", "b.pdf")] })
    const after = withMessage(data, sent, { meId: "me", reading: true })
    expect(after.conversations[0]?.lastMessage).toMatchObject({
      body: "",
      attachmentCount: 2,
      firstAttachmentName: "a.png",
    })
    const edited = withEditedMessage(after, { ...sent, attachments: [file("b", "b.pdf")] })
    expect(edited.conversations[0]?.lastMessage).toMatchObject({
      attachmentCount: 1,
      firstAttachmentName: "b.pdf",
    })
  })
})

describe("outbox entries with files", () => {
  test("carry the files' ids and what the pending copy shows", () => {
    const entry = newEntry(
      "me",
      { channelId: "c1", workspaceId: "w", body: "", attachments: [file("a", "a.png")] },
      "client-1",
      new Date("2026-12-07T10:00:00Z"),
    )
    expect(entry).toMatchObject({
      clientId: "client-1",
      userId: "me",
      state: "sending",
      createdAt: "2026-12-07T10:00:00.000Z",
    })
    expect(entry.attachments.map((a) => a.id)).toEqual(["a"])
    expect(newEntry("me", { channelId: "c1", workspaceId: "w", body: "hi" }).attachments).toEqual(
      [],
    )
  })

  test("stored entries reload as failed, older ones without files", () => {
    const stored = [
      { clientId: "1", userId: "me", channelId: "c", workspaceId: "w", body: "hi", createdAt: "" },
      {
        clientId: "2",
        userId: "me",
        channelId: "c",
        workspaceId: "w",
        body: "",
        createdAt: "",
        state: "sending",
        attachments: [file("a", "a.png"), { id: "junk" }],
      },
      { clientId: "3" },
    ]
    const entries = parseOutbox(stored)
    expect(entries.map((e) => e.clientId)).toEqual(["1", "2"])
    expect(entries[0]?.attachments).toEqual([])
    expect(entries[1]?.attachments.map((a) => a.id)).toEqual(["a"])
    expect(entries.every((e) => e.state === "failed")).toBe(true)
    expect(parseOutbox("nope")).toEqual([])
  })

  test("files that are gone are dropped, with a note naming them", () => {
    const entry = newEntry("me", {
      channelId: "c1",
      workspaceId: "w",
      body: "see these",
      attachments: [file("a", "a.png"), file("b", "b.pdf"), file("c", "c.pdf")],
    })
    expect(withoutMissing(entry, new Set())).toBeNull()
    const one = withoutMissing(entry, new Set(["b"]))
    expect(one?.entry.attachments.map((a) => a.id)).toEqual(["a", "c"])
    expect(one?.note).toContain("b.pdf is no longer uploaded")
    expect(one?.empty).toBe(false)
    expect(withoutMissing(entry, new Set(["a", "b"]))?.note).toContain("a.png and 1 more are")
    const filesOnly = { ...entry, body: " " }
    expect(withoutMissing(filesOnly, new Set(["a", "b", "c"]))?.empty).toBe(true)
  })
})

describe("drafts keep their uploaded files", () => {
  test("files are read back; anything malformed is left out", () => {
    const draft = parseDraft({
      text: "",
      mentions: [],
      attachments: [
        file("a", "a.png"),
        { id: "x", name: "y" },
        file("b", "b.pdf", { url: "https://elsewhere/b" }),
      ],
    })
    expect(draft?.attachments.map((a) => a.id)).toEqual(["a"])
    expect(parseDraft({ text: "hi", mentions: [] })?.attachments).toEqual([])
    expect(parseDraft(null)).toBeNull()
  })
})

describe("pins", () => {
  test("the pinned list follows pins and unpins, most recent first", () => {
    const a = message(1, { pinned: pinnedAt("2026-12-01T00:00:00Z") })
    const b = message(2, { pinned: pinnedAt("2026-12-03T00:00:00Z") })
    const c = message(3, { pinned: pinnedAt("2026-12-02T00:00:00Z") })
    const list = [b, a]
    expect(withPinChange(list, c).map((m) => m.seq)).toEqual([2, 3, 1])
    expect(withPinChange(list, { ...a, pinned: null }).map((m) => m.seq)).toEqual([2])
    expect(withPinChange(list, message(9))).toBe(list)
    // An edit to a pinned message replaces it in place.
    expect(withPinChange(list, { ...a, body: "edited" })[1]?.body).toBe("edited")
  })

  test("socket updates reach the cached pins and messages", () => {
    const qc = new QueryClient()
    const a = message(1, { pinned: pinnedAt("2026-12-01T00:00:00Z") })
    const b = message(2)
    qc.setQueryData(chatKeys.pins("c1"), [a])
    qc.setQueryData(chatKeys.messages("c1"), {
      messages: [a, b],
      hasOlder: false,
      hasNewer: false,
    })
    applyUpdated(qc, "w", { ...b, pinned: pinnedAt("2026-12-05T00:00:00Z") })
    expect(qc.getQueryData<ChatMessage[]>(chatKeys.pins("c1"))?.map((m) => m.id)).toEqual([
      "m2",
      "m1",
    ])
    const window = qc.getQueryData<{ messages: ChatMessage[] }>(chatKeys.messages("c1"))
    expect(window?.messages[1]?.pinned?.by?.name).toBe("Bea")

    applyUpdated(qc, "w", { ...a, pinned: null })
    expect(qc.getQueryData<ChatMessage[]>(chatKeys.pins("c1"))?.map((m) => m.id)).toEqual(["m2"])

    applyDeleted(qc, "w", "c1", "m2")
    expect(qc.getQueryData<ChatMessage[]>(chatKeys.pins("c1"))).toEqual([])
  })

  test("a file removed from a message shows on its cached copy", () => {
    const qc = new QueryClient()
    const m = message(1, { attachments: [file("a", "a.png"), file("b", "b.pdf")] })
    qc.setQueryData(chatKeys.messages("c1"), { messages: [m], hasOlder: false, hasNewer: false })
    applyUpdated(qc, "w", { ...m, attachments: [file("b", "b.pdf")] })
    const window = qc.getQueryData<{ messages: ChatMessage[] }>(chatKeys.messages("c1"))
    expect(window?.messages[0]?.attachments.map((a) => a.id)).toEqual(["b"])
  })
})
