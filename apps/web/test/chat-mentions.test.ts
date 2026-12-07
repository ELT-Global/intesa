import { describe, expect, test } from "bun:test"
import {
  applyCompletion,
  matchPeople,
  previewText,
  snippet,
  toDisplay,
  toWire,
  triggerAt,
} from "../src/lib/chat/mentions"

const ANN = "11111111-1111-4111-8111-111111111111"
const ANN_LEE = "22222222-2222-4222-8222-222222222222"
const names = new Map([
  [ANN, "Ann"],
  [ANN_LEE, "Ann Lee"],
])
const nameOf = (id: string) => names.get(id)

describe("toDisplay / toWire", () => {
  test("round-trips mentions through display names", () => {
    const body = `hi <@${ANN}> and <@${ANN_LEE}>, see WEB-1`
    const { text, mentions } = toDisplay(body, nameOf)
    expect(text).toBe("hi @Ann and @Ann Lee, see WEB-1")
    expect(toWire(text, mentions)).toBe(body)
  })

  test("prefers the longest picked name", () => {
    const mentions = new Map([
      ["Ann", ANN],
      ["Ann Lee", ANN_LEE],
    ])
    expect(toWire("@Ann Lee is here, @Ann too", mentions)).toBe(
      `<@${ANN_LEE}> is here, <@${ANN}> too`,
    )
  })

  test("only converts names that were picked, and not inside longer words", () => {
    const mentions = new Map([["Ann", ANN]])
    expect(toWire("@Anna and @Bob", mentions)).toBe("@Anna and @Bob")
    expect(toWire("@Ann.", mentions)).toBe(`<@${ANN}>.`)
  })

  test("leaves code alone in both directions", () => {
    const mentions = new Map([["Ann", ANN]])
    expect(toWire("`@Ann` @Ann\n```\n@Ann\n```", mentions)).toBe(
      `\`@Ann\` <@${ANN}>\n\`\`\`\n@Ann\n\`\`\``,
    )
    expect(toDisplay(`\`<@${ANN}>\``, nameOf).text).toBe(`\`<@${ANN}>\``)
  })

  test("keeps tokens for people it cannot name", () => {
    const unknown = "33333333-3333-4333-8333-333333333333"
    expect(toDisplay(`<@${unknown}>`, nameOf).text).toBe(`<@${unknown}>`)
  })
})

describe("previewText", () => {
  test("shows names and drops Markdown punctuation", () => {
    expect(previewText(`**Hey** <@${ANN}>, see [the doc](https://x.test)\n> quoted`, nameOf)).toBe(
      "Hey @Ann, see the doc quoted",
    )
  })

  test("drops a mention cut off at the end", () => {
    expect(previewText("hello <@1111", nameOf)).toBe("hello")
  })
})

describe("triggerAt", () => {
  test("finds a mention being typed, spaces included", () => {
    expect(triggerAt("hi @an", 6)).toEqual({ kind: "mention", start: 3, query: "an" })
    expect(triggerAt("@Ann L", 6)).toEqual({ kind: "mention", start: 0, query: "Ann L" })
    expect(triggerAt("hi @", 4)).toEqual({ kind: "mention", start: 3, query: "" })
  })

  test("ignores email addresses and finished thoughts", () => {
    expect(triggerAt("mail a@b", 8)).toBeNull()
    expect(triggerAt("@a b c d", 8)).toBeNull()
    expect(triggerAt("@ann\nnext", 9)).toBeNull()
  })

  test("finds a task being typed but not a heading", () => {
    expect(triggerAt("see #WEB-1", 10)).toEqual({ kind: "task", start: 4, query: "WEB-1" })
    expect(triggerAt("# Title", 7)).toBeNull()
    expect(triggerAt("#", 1)).toBeNull()
    expect(triggerAt("a#b", 3)).toBeNull()
  })
})

describe("applyCompletion", () => {
  test("replaces the trigger and adds a space", () => {
    const t = triggerAt("hi @an", 6)
    if (!t) throw new Error("no trigger")
    expect(applyCompletion("hi @an", t, 6, "@Ann")).toEqual({ text: "hi @Ann ", caret: 8 })
  })

  test("reuses a following space", () => {
    const t = triggerAt("see #we now", 7)
    if (!t) throw new Error("no trigger")
    expect(applyCompletion("see #we now", t, 7, "WEB-1")).toEqual({
      text: "see WEB-1 now",
      caret: 10,
    })
  })
})

describe("matchPeople", () => {
  const people = [
    { name: "Ann Lee", email: "ann@x.test" },
    { name: "Bob Ray", email: "robert@x.test" },
  ]
  test("matches the start of any name word or the email", () => {
    expect(matchPeople(people, "lee").map((p) => p.name)).toEqual(["Ann Lee"])
    expect(matchPeople(people, "rob").map((p) => p.name)).toEqual(["Bob Ray"])
    expect(matchPeople(people, "").length).toBe(2)
    expect(matchPeople(people, "nn")).toEqual([])
  })
})

describe("snippet", () => {
  test("splits around the first match, case-insensitively", () => {
    expect(snippet("Deploy is done", "IS")).toEqual({
      before: "Deploy ",
      match: "is",
      after: " done",
    })
  })

  test("clips long text with ellipses", () => {
    const text = `${"a".repeat(100)} needle ${"b".repeat(100)}`
    const s = snippet(text, "needle", 10)
    expect(s.before.startsWith("…")).toBe(true)
    expect(s.match).toBe("needle")
    expect(s.after.endsWith("…")).toBe(true)
  })
})
