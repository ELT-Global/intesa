import { describe, expect, test } from "bun:test"
import { buildTimeline, dayLabel, localDay } from "../src/lib/chat/timeline"

// Local times, so day boundaries match the machine running the tests.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString()

const msg = (id: string, seq: number | null, authorId: string, createdAt: string) => ({
  id,
  seq,
  authorId,
  createdAt,
})

const shape = (items: ReturnType<typeof buildTimeline>) =>
  items.map((i) => (i.kind === "message" ? `${i.key}${i.continued ? "+" : ""}` : i.kind))

describe("buildTimeline", () => {
  test("groups runs by one author within five minutes", () => {
    const items = buildTimeline(
      [
        msg("a", 1, "ann", at(3, 10, 0)),
        msg("b", 2, "ann", at(3, 10, 4)),
        msg("c", 3, "ann", at(3, 10, 10)),
        msg("d", 4, "bob", at(3, 10, 11)),
        msg("e", 5, "ann", at(3, 10, 12)),
      ],
      { unreadAfterSeq: null, meId: "me" },
    )
    expect(shape(items)).toEqual(["day", "a", "b+", "c", "d", "e"])
  })

  test("starts a new day with a divider and a fresh header", () => {
    const items = buildTimeline(
      [msg("a", 1, "ann", at(3, 23, 58)), msg("b", 2, "ann", at(4, 0, 1))],
      { unreadAfterSeq: null, meId: "me" },
    )
    expect(shape(items)).toEqual(["day", "a", "day", "b"])
    expect(items[0]).toMatchObject({ kind: "day", day: localDay(at(3, 23, 58)) })
  })

  test("puts the New divider before the first unread message by someone else", () => {
    const items = buildTimeline(
      [
        msg("a", 1, "ann", at(3, 10, 0)),
        msg("b", 2, "me", at(3, 10, 1)),
        msg("c", 3, "ann", at(3, 10, 2)),
        msg("d", 4, "ann", at(3, 10, 3)),
      ],
      { unreadAfterSeq: 1, meId: "me" },
    )
    expect(shape(items)).toEqual(["day", "a", "b", "new", "c", "d+"])
  })

  test("pending messages follow and group like sent ones", () => {
    const items = buildTimeline(
      [msg("a", 1, "me", at(3, 10, 0)), msg("tmp", null, "me", at(3, 10, 1))],
      { unreadAfterSeq: 0, meId: "me" },
    )
    expect(shape(items)).toEqual(["day", "a", "tmp+"])
  })
})

describe("dayLabel", () => {
  const now = new Date(2026, 10, 5, 12)
  test("names today and yesterday", () => {
    expect(dayLabel("2026-11-05", now)).toBe("Today")
    expect(dayLabel("2026-11-04", now)).toBe("Yesterday")
  })
  test("adds the year only for other years", () => {
    expect(dayLabel("2026-11-01", now)).not.toContain("2026")
    expect(dayLabel("2025-11-01", now)).toContain("2025")
  })
})
