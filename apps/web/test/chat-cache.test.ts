import { describe, expect, test } from "bun:test"
import type { ChatChannelSummary, ChatMessage } from "@intesa/api/schemas"
import { chatBadge, withMessage, withRead } from "../src/lib/chat/summaries"
import { typingLabel } from "../src/lib/chat/typing"
import {
  appendNewer,
  insertMessage,
  mergeNewest,
  prependOlder,
  removeMessage,
} from "../src/lib/chat/window"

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
const seqs = (w: { messages: ChatMessage[] }) => w.messages.map((m) => m.seq)
const win = (list: number[], hasOlder = false, hasNewer = false) => ({
  messages: list.map((s) => message(s)),
  hasOlder,
  hasNewer,
})

describe("message window", () => {
  test("a newest page that overlaps keeps the older pages loaded before it", () => {
    const merged = mergeNewest(win([1, 2, 3, 4, 5], false), win([4, 5, 6], true))
    expect(seqs(merged)).toEqual([1, 2, 3, 4, 5, 6])
    expect(merged.hasOlder).toBe(false)
  })

  test("a newest page with a gap before it replaces the stale window", () => {
    const merged = mergeNewest(win([1, 2], false), win([50, 51], true))
    expect(seqs(merged)).toEqual([50, 51])
    expect(merged.hasOlder).toBe(true)
  })

  test("messages that arrived while the page was in flight survive the merge", () => {
    expect(seqs(mergeNewest(win([5, 9]), win([4, 5, 6], true)))).toEqual([4, 5, 6, 9])
  })

  test("the page wins for the range it covers (deleted messages drop out)", () => {
    expect(seqs(mergeNewest(win([1, 2, 3]), win([1, 3])))).toEqual([1, 3])
  })

  test("insert dedupes, keeps order, and skips a window away from the newest", () => {
    expect(seqs(insertMessage(win([1, 3]), message(2)))).toEqual([1, 2, 3])
    expect(seqs(insertMessage(win([1, 2]), message(2, { body: "edited" })))).toEqual([1, 2])
    expect(seqs(insertMessage(win([1, 2], false, true), message(9)))).toEqual([1, 2])
  })

  test("prepend, append and remove", () => {
    const older = prependOlder(win([3, 4], true, false), win([1, 2, 3], false, true))
    expect(seqs(older)).toEqual([1, 2, 3, 4])
    expect(older).toMatchObject({ hasOlder: false, hasNewer: false })
    const newer = appendNewer(win([1, 2], true, true), win([3], true, false))
    expect(seqs(newer)).toEqual([1, 2, 3])
    expect(newer.hasNewer).toBe(false)
    expect(seqs(removeMessage(win([1, 2]), "m1"))).toEqual([2])
  })
})

const summary = (extra: Partial<ChatChannelSummary>): ChatChannelSummary => ({
  id: "c1",
  workspaceId: "w",
  kind: "channel",
  name: "general",
  description: null,
  visibility: "public",
  createdBy: "ann",
  createdAt: "",
  lastMessageAt: null,
  lastSeq: 1,
  memberCount: 2,
  pinCount: 0,
  otherUser: null,
  lastReadSeq: 1,
  unread: 0,
  mentions: 0,
  lastMessage: null,
  ...extra,
})

describe("conversation summaries", () => {
  test("the badge counts direct messages and mentions; channel chatter is a dot", () => {
    expect(chatBadge([summary({ unread: 4 })])).toEqual({ count: 0, dot: true })
    expect(
      chatBadge([
        summary({ unread: 4, mentions: 1 }),
        summary({ id: "d", kind: "direct", unread: 2 }),
      ]),
    ).toEqual({ count: 3, dot: false })
    expect(chatBadge([])).toEqual({ count: 0, dot: false })
  })

  test("a new message counts once, as a mention when it names you", () => {
    const data = { conversations: [summary({})], online: [] }
    const m = message(2, { mentions: ["me"] })
    const once = withMessage(data, m, { meId: "me", reading: false })
    expect(once.conversations[0]).toMatchObject({ unread: 1, mentions: 1, lastSeq: 2 })
    expect(withMessage(once, m, { meId: "me", reading: false })).toBe(once)
  })

  test("nothing is unread while you are reading, or for your own messages", () => {
    const data = { conversations: [summary({})], online: [] }
    expect(
      withMessage(data, message(2), { meId: "me", reading: true }).conversations[0]?.unread,
    ).toBe(0)
    const mine = message(2, { author: { id: "me", name: "Me", avatarUrl: null } })
    expect(withMessage(data, mine, { meId: "me", reading: false }).conversations[0]).toMatchObject({
      unread: 0,
      lastReadSeq: 2,
    })
  })

  test("reading to the end clears counts; part of the way asks the server", () => {
    const data = { conversations: [summary({ lastSeq: 5, unread: 3, mentions: 1 })], online: [] }
    expect(withRead(data, "c1", 5)?.conversations[0]).toMatchObject({
      unread: 0,
      mentions: 0,
      lastReadSeq: 5,
    })
    expect(withRead(data, "c1", 3)).toBeNull()
  })
})

describe("typingLabel", () => {
  test("names one or two people, then summarises", () => {
    expect(typingLabel([])).toBeNull()
    expect(typingLabel(["Alan"])).toBe("Alan is typing…")
    expect(typingLabel(["Alan", "Bea"])).toBe("Alan and Bea are typing…")
    expect(typingLabel(["A", "B", "C"])).toBe("Several people are typing…")
  })
})
