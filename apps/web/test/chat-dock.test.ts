import { describe, expect, test } from "bun:test"
import {
  capPopups,
  closePopup,
  collapsePopup,
  type DockState,
  dockCapacity,
  expandPopup,
  isChatPath,
  onArrival,
  openPopup,
  parseDock,
  togglePopup,
} from "../src/lib/chat/dock"

const ids = (s: DockState) => s.map((p) => p.channelId)
const popup = (channelId: string, collapsed = false) => ({ channelId, collapsed })

describe("openPopup", () => {
  test("adds a new popup in front, expanded", () => {
    const state = openPopup([popup("a", true)], "b")
    expect(state).toEqual([popup("b"), popup("a", true)])
  })

  test("expands an existing popup and brings it to the front", () => {
    const state = openPopup([popup("a"), popup("b", true)], "b")
    expect(state).toEqual([popup("b"), popup("a")])
  })

  test("clears the attention effect of the popup it opens", () => {
    const state = openPopup([{ channelId: "a", collapsed: true, attention: 2 }], "a")
    expect(state[0]?.attention).toBeUndefined()
  })

  test("asks for focus when told to, counting up so the request repeats", () => {
    const once = openPopup([], "a", { focus: true })
    expect(once[0]?.focus).toBe(1)
    const twice = openPopup(collapsePopup(once, "a"), "a", { focus: true })
    expect(twice[0]?.focus).toBe(2)
    expect(openPopup([], "a")[0]?.focus).toBeUndefined()
  })

  test("drops the oldest popups past the cap", () => {
    const state = openPopup([popup("c"), popup("b"), popup("a")], "d", { max: 3 })
    expect(ids(state)).toEqual(["d", "c", "b"])
  })
})

describe("collapse, expand, toggle and close", () => {
  const start: DockState = [popup("a"), popup("b", true)]

  test("collapse and expand keep the order", () => {
    expect(collapsePopup(start, "a")).toEqual([popup("a", true), popup("b", true)])
    expect(expandPopup(start, "b")).toEqual([popup("a"), popup("b")])
  })

  test("expanding clears the attention effect", () => {
    const state = expandPopup([{ channelId: "a", collapsed: true, attention: 3 }], "a")
    expect(state).toEqual([popup("a")])
  })

  test("toggle flips one popup", () => {
    expect(togglePopup(start, "a")).toEqual([popup("a", true), popup("b", true)])
    expect(togglePopup(start, "b")).toEqual([popup("a"), popup("b")])
  })

  test("close removes it", () => {
    expect(closePopup(start, "a")).toEqual([popup("b", true)])
  })

  test("returns the same state when nothing changes", () => {
    expect(collapsePopup(start, "b")).toBe(start)
    expect(expandPopup(start, "a")).toBe(start)
    expect(closePopup(start, "zzz")).toBe(start)
    expect(togglePopup(start, "zzz")).toBe(start)
  })
})

describe("capPopups and dockCapacity", () => {
  test("keeps the newest", () => {
    const state = [popup("c"), popup("b"), popup("a")]
    expect(ids(capPopups(state, 2))).toEqual(["c", "b"])
    expect(capPopups(state, 3)).toBe(state)
  })

  test("fits three on wide screens, two on tablets, one on phones", () => {
    expect(dockCapacity(1440)).toBe(3)
    expect(dockCapacity(1280)).toBe(3)
    expect(dockCapacity(1279)).toBe(2)
    expect(dockCapacity(768)).toBe(2)
    expect(dockCapacity(767)).toBe(1)
    expect(dockCapacity(320)).toBe(1)
  })
})

describe("onArrival", () => {
  const channel = { direct: false, mentionsMe: false }

  test("does nothing without a popup for the conversation", () => {
    const state: DockState = [popup("a", true)]
    expect(onArrival(state, { channelId: "b", direct: true, mentionsMe: false })).toBe(state)
  })

  test("does nothing to an expanded popup", () => {
    const state: DockState = [popup("a")]
    expect(onArrival(state, { channelId: "a", ...channel })).toBe(state)
    expect(onArrival(state, { channelId: "a", direct: true, mentionsMe: false })).toBe(state)
  })

  test("a direct message brings its collapsed popup back up", () => {
    const state = onArrival([popup("a", true), popup("b", true)], {
      channelId: "a",
      direct: true,
      mentionsMe: false,
    })
    expect(state).toEqual([popup("a"), popup("b", true)])
  })

  test("a mention in a channel brings its collapsed popup back up", () => {
    const state = onArrival([popup("a", true)], {
      channelId: "a",
      direct: false,
      mentionsMe: true,
    })
    expect(state).toEqual([popup("a")])
  })

  test("other channel chatter keeps it collapsed and asks for attention each time", () => {
    const once = onArrival([popup("a", true)], { channelId: "a", ...channel })
    expect(once).toEqual([{ channelId: "a", collapsed: true, attention: 1 }])
    const twice = onArrival(once, { channelId: "a", ...channel })
    expect(twice[0]?.attention).toBe(2)
    expect(twice[0]?.collapsed).toBe(true)
  })
})

describe("parseDock", () => {
  test("keeps well-formed popups, without the passing effects", () => {
    expect(
      parseDock([
        { channelId: "a", collapsed: true, attention: 4, focus: 2 },
        { channelId: "b", collapsed: false },
      ]),
    ).toEqual([popup("a", true), popup("b")])
  })

  test("drops anything else, and duplicates", () => {
    expect(parseDock(null)).toEqual([])
    expect(parseDock({ channelId: "a" })).toEqual([])
    expect(
      parseDock([
        { channelId: "a", collapsed: "yes" },
        { channelId: 3, collapsed: true },
        "a",
        { channelId: "b", collapsed: true },
        { channelId: "b", collapsed: false },
      ]),
    ).toEqual([popup("b", true)])
  })
})

describe("isChatPath", () => {
  test("matches the chat page and its conversations only", () => {
    expect(isChatPath("/w/acme/chat")).toBe(true)
    expect(isChatPath("/w/acme/chat/")).toBe(true)
    expect(isChatPath("/w/acme/chat/c123")).toBe(true)
    expect(isChatPath("/w/acme/home")).toBe(false)
    expect(isChatPath("/w/acme/chatter")).toBe(false)
    expect(isChatPath("/w/chat/projects/p1")).toBe(false)
  })
})
