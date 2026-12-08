import { afterEach, describe, expect, it, mock } from "bun:test"
import { ensureSyntaxTree } from "@codemirror/language"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  createMarkdownEditorExtensions,
  enterOrSubmit,
  highlightPattern,
  highlights,
  newlineContinue,
} from "./index"

const FENCE = "```"

function createTestView(doc: string, cursor = doc.length, extra: unknown[] = []) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [createMarkdownEditorExtensions(), extra as never],
    }),
    parent,
  })
  ensureSyntaxTree(view.state, view.state.doc.length, 1000)
  return view
}

const lines = (...l: string[]) => l.join("\n")

afterEach(() => {
  document.body.innerHTML = ""
})

/** Presses Enter as a message box does; returns the text after and whether it submitted. */
function enter(doc: string, cursor = doc.length) {
  const view = createTestView(doc, cursor)
  const submit = mock(() => {})
  expect(enterOrSubmit(view, submit)).toBe(true)
  return {
    text: view.state.doc.toString(),
    caret: view.state.selection.main.head,
    submitted: submit.mock.calls.length > 0,
  }
}

describe("enterOrSubmit", () => {
  it("submits from an ordinary line and leaves the text alone", () => {
    expect(enter("hello **world**")).toEqual({
      text: "hello **world**",
      caret: 15,
      submitted: true,
    })
  })

  it("submits from a quote and from inline code", () => {
    expect(enter("> quoted").submitted).toBe(true)
    expect(enter("run `bun test`").submitted).toBe(true)
  })

  it("adds a line inside a fenced code block", () => {
    const doc = lines(FENCE, "const a = 1", FENCE)
    const r = enter(doc, doc.indexOf("1") + 1)
    expect(r.submitted).toBe(false)
    expect(r.text).toBe(lines(FENCE, "const a = 1", "", FENCE))
  })

  it("keeps the indentation of a code line", () => {
    const doc = lines(FENCE, "  indented", FENCE)
    const r = enter(doc, doc.indexOf("indented") + "indented".length)
    expect(r.text).toBe(lines(FENCE, "  indented", "  ", FENCE))
    expect(r.submitted).toBe(false)
  })

  it("closes a fence that was just opened instead of sending it", () => {
    const r = enter("```ts")
    expect(r.submitted).toBe(false)
    expect(r.text).toBe(lines("```ts", "", FENCE))
    expect(r.caret).toBe("```ts\n".length)
  })

  it("submits from the closing fence line of a finished block", () => {
    const r = enter(lines(FENCE, "code", FENCE))
    expect(r.submitted).toBe(true)
    expect(r.text).toBe(lines(FENCE, "code", FENCE))
  })

  it("continues a list from a non-empty item", () => {
    expect(enter("- one")).toEqual({ text: "- one\n- ", caret: 8, submitted: false })
    expect(enter("1. one").text).toBe("1. one\n2. ")
    expect(enter("- [ ] todo").text).toBe("- [ ] todo\n- [ ] ")
  })

  it("ends the list on an empty item, then submits from the line left behind", () => {
    // The second item: CodeMirror on its own would space the list out instead.
    const ended = enter("- one\n- ")
    expect(ended).toEqual({ text: "- one\n", caret: 6, submitted: false })
    expect(enter(ended.text).submitted).toBe(true)
    expect(enter("- ").text).toBe("")
    expect(enter("1. one\n2. ").text).toBe("1. one\n")
  })

  it("does not treat a dash without a space as a list", () => {
    expect(enter("-1 degrees").submitted).toBe(true)
  })
})

describe("newlineContinue", () => {
  const shiftEnter = (doc: string, cursor = doc.length) => {
    const view = createTestView(doc, cursor)
    expect(newlineContinue(view)).toBe(true)
    return view.state.doc.toString()
  }

  it("adds a plain line on an ordinary line", () => {
    expect(shiftEnter("hello")).toBe("hello\n")
    expect(shiftEnter("hello world", 5)).toBe("hello\n world")
  })

  it("continues lists and quotes", () => {
    expect(shiftEnter("- one")).toBe("- one\n- ")
    expect(shiftEnter("> said")).toBe("> said\n> ")
  })

  it("keeps code indentation", () => {
    const doc = lines(FENCE, "  x", FENCE)
    expect(shiftEnter(doc, doc.indexOf("x") + 1)).toBe(lines(FENCE, "  x", "  ", FENCE))
  })
})

describe("highlights", () => {
  it("matches picked names (longest first, whole words) and task keys", () => {
    const re = highlightPattern({ mentions: ["Ann", "Ann Lee"], tasks: true }) as RegExp
    const found = [..."@Ann Lee and @Ann, @Annie, WEB-12, xWEB-1, WEB-0".matchAll(re)].map(
      (m) => m[0],
    )
    expect(found).toEqual(["@Ann Lee", "@Ann", "WEB-12"])
  })

  it("has nothing to look for without names or tasks", () => {
    expect(highlightPattern({})).toBeNull()
    expect(highlightPattern({ mentions: [] })).toBeNull()
  })

  it("marks mentions and task keys outside code only", () => {
    const view = createTestView("Hi @Grace Hopper, see WEB-7 and `@Grace Hopper WEB-8`", 0, [
      highlights({ mentions: ["Grace Hopper"], tasks: true }),
    ])
    const text = (cls: string) =>
      [...view.dom.querySelectorAll(`.${cls}`)].map((el) => el.textContent)
    expect(text("cm-lp-mention")).toEqual(["@Grace Hopper"])
    expect(text("cm-lp-taskref")).toEqual(["WEB-7"])
    // The chips are marks: the document keeps the plain text.
    expect(view.state.doc.toString()).toContain("@Grace Hopper, see WEB-7")
  })
})
