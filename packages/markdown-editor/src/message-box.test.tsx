import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { EditorView } from "@codemirror/view"
import { act, createRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MarkdownEditor, type MarkdownEditorHandle, preloadMarkdownEditor } from "./index"
import { resetMarkdownEditorForTests } from "./markdown-editor"
import type { MarkdownEditorProps } from "./types"

// The hooks a chat message box uses (Enter to send, keys and pastes seen first, a handle,
// extra ARIA, chips), in the CodeMirror view and in the textarea that precedes it.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLElement | null = null

function render(node: React.ReactNode) {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root?.render(node))
}

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
  host = null
})

const content = () => document.querySelector<HTMLElement>(".cm-content")
const textarea = () => document.querySelector<HTMLTextAreaElement>("textarea.cm-plain")
const view = () => {
  const found = EditorView.findFromDOM(content()?.closest(".cm-editor") as HTMLElement)
  if (!found) throw new Error("no EditorView")
  return found
}

type BoxProps = Partial<MarkdownEditorProps> & { initial?: string }

/** A controlled box that records its text and caret. */
function Box({ initial = "", ...rest }: BoxProps) {
  const [value, setValue] = useState(initial)
  const [caret, setCaret] = useState(-1)
  return (
    <>
      <MarkdownEditor
        label="Message"
        value={value}
        onChange={setValue}
        onSelectionChange={setCaret}
        {...rest}
      />
      <output data-caret={caret}>{value}</output>
    </>
  )
}
const out = () => document.querySelector("output")?.textContent
const caretOut = () => Number(document.querySelector("output")?.getAttribute("data-caret"))

function press(el: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  act(() => void el.dispatchEvent(event))
  return event
}

function paste(el: Element) {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
  act(() => void el.dispatchEvent(event))
  return event
}

describe("message box in the editor", () => {
  beforeEach(async () => {
    await preloadMarkdownEditor()
  })

  it("submits on Enter from an ordinary line, without inserting anything", () => {
    const onSubmit = mock(() => {})
    render(<Box initial="hello" onSubmit={onSubmit} />)
    act(() => view().dispatch({ selection: { anchor: 5 } }))
    const event = press(content() as HTMLElement, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    expect(view().state.doc.toString()).toBe("hello")
  })

  it("continues a list on Enter instead of submitting", () => {
    const onSubmit = mock(() => {})
    render(<Box initial="- one" onSubmit={onSubmit} />)
    act(() => view().dispatch({ selection: { anchor: 5 } }))
    press(content() as HTMLElement, { key: "Enter" })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(out()).toBe("- one\n- ")
  })

  it("adds a line on Shift+Enter and submits on Ctrl+Enter", () => {
    const onSubmit = mock(() => {})
    render(<Box initial="one" onSubmit={onSubmit} />)
    act(() => view().dispatch({ selection: { anchor: 3 } }))
    press(content() as HTMLElement, { key: "Enter", shiftKey: true })
    expect(out()).toBe("one\n")
    expect(onSubmit).not.toHaveBeenCalled()
    press(content() as HTMLElement, { key: "Enter", ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(out()).toBe("one\n")
  })

  it("leaves Enter to the document editor when there is nothing to submit", () => {
    render(<Box initial="one" />)
    act(() => view().dispatch({ selection: { anchor: 3 } }))
    press(content() as HTMLElement, { key: "Enter" })
    expect(out()).toBe("one\n")
  })

  it("does nothing on Enter while an IME composition is active", () => {
    const onSubmit = mock(() => {})
    const onKey = mock(() => true)
    render(<Box initial="ni" onSubmit={onSubmit} onKey={onKey} />)
    // The Enter that confirms a composition belongs to the IME.
    press(content() as HTMLElement, { key: "Enter", isComposing: true })
    press(content() as HTMLElement, { key: "Enter", keyCode: 229 })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onKey).not.toHaveBeenCalled()
  })

  it("gives keys to onKey before its own keymaps", () => {
    const onSubmit = mock(() => {})
    const seen: string[] = []
    const onKey = (e: KeyboardEvent) => {
      seen.push(e.key)
      return e.key === "Enter" || e.key === "Tab"
    }
    render(<Box initial="- item" onSubmit={onSubmit} onKey={onKey} />)
    act(() => view().dispatch({ selection: { anchor: 6 } }))
    const enter = press(content() as HTMLElement, { key: "Enter" })
    // Taken: neither the list continuation nor the submit ran.
    expect(enter.defaultPrevented).toBe(true)
    expect(out()).toBe("- item")
    expect(onSubmit).not.toHaveBeenCalled()
    // Tab would indent the list item; taken, it does not.
    press(content() as HTMLElement, { key: "Tab" })
    expect(out()).toBe("- item")
    // Not taken: the editor still gets it.
    const esc = press(content() as HTMLElement, { key: "Escape" })
    expect(esc.defaultPrevented).toBe(false)
    expect(seen).toEqual(["Enter", "Tab", "Escape"])
  })

  it("lets onPaste take a paste so nothing is inserted", () => {
    const onPaste = mock(() => true)
    render(<Box initial="text" onPaste={onPaste} />)
    const event = paste(content() as HTMLElement)
    expect(onPaste).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    expect(view().state.doc.toString()).toBe("text")
  })

  it("setText replaces the text, places the caret and reports both", () => {
    const handle = createRef<MarkdownEditorHandle>()
    render(<Box initial="Hey @gra" ref={handle} />)
    const before = view()
    act(() => handle.current?.setText("Hey @Grace Hopper  there", 18))
    expect(view()).toBe(before)
    expect(view().state.doc.toString()).toBe("Hey @Grace Hopper  there")
    expect(view().state.selection.main.head).toBe(18)
    expect(out()).toBe("Hey @Grace Hopper  there")
    expect(caretOut()).toBe(18)
    act(() => handle.current?.setText(""))
    expect(out()).toBe("")
    expect(caretOut()).toBe(0)
  })

  it("focus() puts the caret at the end the first time, then keeps it", () => {
    const handle = createRef<MarkdownEditorHandle>()
    render(<Box initial="draft text" ref={handle} />)
    expect(document.activeElement).not.toBe(content())
    act(() => handle.current?.focus())
    expect(document.activeElement).toBe(content())
    expect(view().state.selection.main.head).toBe(10)
    act(() => view().dispatch({ selection: { anchor: 3 } }))
    act(() => content()?.blur())
    act(() => handle.current?.focus())
    expect(document.activeElement).toBe(content())
    expect(view().state.selection.main.head).toBe(3)
  })

  it("focus() from a keydown elsewhere moves focus before the key is delivered", () => {
    // "Type anywhere": the page's keydown handler focuses the box, and the browser then
    // delivers the character to whatever is focused. Focus must have moved by then.
    const handle = createRef<MarkdownEditorHandle>()
    render(<Box initial="abc" ref={handle} />)
    let focusedInHandler: Element | null = null
    const onKeyDown = () => {
      handle.current?.focus()
      focusedInHandler = document.activeElement
    }
    document.addEventListener("keydown", onKeyDown)
    try {
      press(document.body, { key: "x" })
    } finally {
      document.removeEventListener("keydown", onKeyDown)
    }
    expect(focusedInHandler as Element | null).toBe(content())
    expect(view().state.selection.main.head).toBe(3)
  })

  it("reports the caret as it moves", () => {
    render(<Box initial="abcdef" />)
    act(() => view().dispatch({ selection: { anchor: 4 } }))
    expect(caretOut()).toBe(4)
    act(() => view().dispatch({ changes: { from: 6, insert: "g" }, selection: { anchor: 7 } }))
    expect(out()).toBe("abcdefg")
    expect(caretOut()).toBe(7)
  })

  it("puts extra attributes on the editable element and updates them in place", () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <MarkdownEditor
            label="Message"
            value=""
            onChange={() => {}}
            contentAttributes={{
              "aria-autocomplete": "list",
              "aria-controls": open ? "list-1" : undefined,
              "aria-activedescendant": open ? "list-1-0" : undefined,
            }}
          />
          <button type="button" onClick={() => setOpen((o) => !o)}>
            toggle
          </button>
        </>
      )
    }
    render(<Harness />)
    const before = view()
    const el = content() as HTMLElement
    expect(el.getAttribute("aria-autocomplete")).toBe("list")
    expect(el.hasAttribute("aria-controls")).toBe(false)
    expect(el.getAttribute("aria-label")).toBe("Message")
    act(() => document.querySelector("button")?.click())
    expect(el.getAttribute("aria-controls")).toBe("list-1")
    expect(el.getAttribute("aria-activedescendant")).toBe("list-1-0")
    act(() => document.querySelector("button")?.click())
    expect(el.hasAttribute("aria-controls")).toBe(false)
    expect(view()).toBe(before)
  })

  it("shows picked mentions as chips and follows new picks without a new view", () => {
    function Harness() {
      const [names, setNames] = useState<string[]>([])
      return (
        <>
          <MarkdownEditor
            label="Message"
            value="ping @Ada Lovelace and @Grace Hopper about WEB-3"
            onChange={() => {}}
            highlights={{ mentions: names, tasks: true }}
          />
          <button type="button" onClick={() => setNames(["Grace Hopper"])}>
            pick
          </button>
        </>
      )
    }
    render(<Harness />)
    const before = view()
    const chips = (cls: string) =>
      [...document.querySelectorAll(`.${cls}`)].map((el) => el.textContent)
    expect(chips("cm-lp-mention")).toEqual([])
    expect(chips("cm-lp-taskref")).toEqual(["WEB-3"])
    act(() => document.querySelector("button")?.click())
    expect(chips("cm-lp-mention")).toEqual(["@Grace Hopper"])
    expect(view()).toBe(before)
  })

  it("marks the wrapper for the compact chat look", () => {
    render(<Box variant="chat" />)
    const wrapper = document.querySelector("[data-editor]")
    expect(wrapper?.classList.contains("cm-chat")).toBe(true)
    expect(wrapper?.classList.contains("cm-doc-editor")).toBe(true)
  })
})

describe("message box in the textarea fallback", () => {
  beforeEach(() => resetMarkdownEditorForTests(() => new Promise(() => {})))
  afterEach(() => resetMarkdownEditorForTests())

  it("submits on Enter but not on Shift+Enter", () => {
    const onSubmit = mock(() => {})
    render(<Box initial="hi" onSubmit={onSubmit} />)
    const area = textarea() as HTMLTextAreaElement
    expect(press(area, { key: "Enter" }).defaultPrevented).toBe(true)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(press(area, { key: "Enter", shiftKey: true }).defaultPrevented).toBe(false)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it("gives keys to onKey first and skips IME compositions", () => {
    const onSubmit = mock(() => {})
    const onKey = mock((e: KeyboardEvent) => e.key === "Enter")
    render(<Box onSubmit={onSubmit} onKey={onKey} />)
    const area = textarea() as HTMLTextAreaElement
    expect(press(area, { key: "Enter" }).defaultPrevented).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
    press(area, { key: "Enter", keyCode: 229 })
    expect(onKey).toHaveBeenCalledTimes(1)
  })

  it("lets onPaste take a paste", () => {
    render(<Box onPaste={() => true} />)
    expect(paste(textarea() as HTMLTextAreaElement).defaultPrevented).toBe(true)
  })

  it("has the same handle: setText and focus at the end", () => {
    const handle = createRef<MarkdownEditorHandle>()
    render(<Box initial="draft" ref={handle} />)
    const area = textarea() as HTMLTextAreaElement
    area.setSelectionRange(0, 0)
    act(() => handle.current?.focus())
    expect(document.activeElement).toBe(area)
    expect(area.selectionStart).toBe(5)
    act(() => handle.current?.setText("Hi @Ada Lovelace ", 3))
    expect(area.value).toBe("Hi @Ada Lovelace ")
    expect(area.selectionStart).toBe(3)
    expect(out()).toBe("Hi @Ada Lovelace ")
    expect(caretOut()).toBe(3)
  })

  it("puts the extra attributes on the textarea", () => {
    render(<Box contentAttributes={{ "aria-autocomplete": "list", "aria-controls": undefined }} />)
    const area = textarea() as HTMLTextAreaElement
    expect(area.getAttribute("aria-autocomplete")).toBe("list")
    expect(area.hasAttribute("aria-controls")).toBe(false)
  })
})
