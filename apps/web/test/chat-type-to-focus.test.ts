import { describe, expect, test } from "bun:test"
import {
  EDITABLE,
  INSIDE_OVERLAY,
  PRESSABLE,
  type TypeToFocusContext,
  typeToFocus,
} from "../src/lib/chat/type-to-focus"

type Kind = "plain" | "editable" | "overlay" | "pressable"

/** An element that answers `closest` for the selector its kind stands for. */
const element = (kind: Kind) => ({
  closest: (selector: string) =>
    (kind === "editable" && selector === EDITABLE) ||
    (kind === "overlay" && selector === INSIDE_OVERLAY) ||
    (kind === "pressable" && selector === PRESSABLE)
      ? {}
      : null,
})

type Press = Partial<
  Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented"
  >
> & { altGr?: boolean }

const press = ({ altGr, ...init }: Press = {}) => ({
  key: "a",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  defaultPrevented: false,
  getModifierState: (m: string) => m === "AltGraph" && !!altGr,
  ...init,
})

const ctx = (over: Partial<TypeToFocusContext> = {}): TypeToFocusContext => ({
  target: element("plain"),
  active: element("plain"),
  selected: false,
  overlayOpen: false,
  ...over,
})

describe("typeToFocus", () => {
  test("printable keys typed on the page go to the message box", () => {
    expect(typeToFocus(press(), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "Z", shiftKey: true }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "?", shiftKey: true }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "é" }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "1" }), ctx({ target: null, active: null }))).toBe(true)
  })

  test("keys that type nothing stay where they are", () => {
    for (const key of ["Enter", "Tab", "Escape", "ArrowUp", "Backspace", "F5", "Shift", "Dead"]) {
      expect(typeToFocus(press({ key }), ctx())).toBe(false)
    }
  })

  test("shortcuts with Ctrl, Cmd or Alt are left alone, but AltGr characters type", () => {
    expect(typeToFocus(press({ ctrlKey: true }), ctx())).toBe(false)
    expect(typeToFocus(press({ metaKey: true }), ctx())).toBe(false)
    expect(typeToFocus(press({ altKey: true }), ctx())).toBe(false)
    expect(typeToFocus(press({ key: "@", ctrlKey: true, altKey: true, altGr: true }), ctx())).toBe(
      true,
    )
  })

  test("pasting with nothing focused goes to the message box", () => {
    expect(typeToFocus(press({ key: "v", ctrlKey: true }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "v", metaKey: true }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "V", ctrlKey: true, shiftKey: true }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: "v", ctrlKey: true, altKey: true }), ctx())).toBe(false)
    expect(
      typeToFocus(press({ key: "v", ctrlKey: true }), ctx({ active: element("editable") })),
    ).toBe(false)
  })

  test("not while composing text with an input method", () => {
    expect(typeToFocus(press({ isComposing: true }), ctx())).toBe(false)
    expect(typeToFocus(press({ key: "Process" }), ctx())).toBe(false)
  })

  test("not when something else already handled the key", () => {
    expect(typeToFocus(press({ defaultPrevented: true }), ctx())).toBe(false)
  })

  test("not while typing somewhere else", () => {
    expect(typeToFocus(press(), ctx({ target: element("editable") }))).toBe(false)
    expect(typeToFocus(press(), ctx({ active: element("editable") }))).toBe(false)
  })

  test("not inside or while a dialog, menu or popover is open", () => {
    expect(typeToFocus(press(), ctx({ target: element("overlay") }))).toBe(false)
    expect(typeToFocus(press(), ctx({ active: element("overlay") }))).toBe(false)
    expect(typeToFocus(press(), ctx({ overlayOpen: true }))).toBe(false)
  })

  test("not while text is selected, so it can be copied", () => {
    expect(typeToFocus(press(), ctx({ selected: true }))).toBe(false)
    expect(typeToFocus(press({ key: "v", ctrlKey: true }), ctx({ selected: true }))).toBe(false)
  })

  test("Space still presses a focused button, but letters move on", () => {
    expect(typeToFocus(press({ key: " " }), ctx())).toBe(true)
    expect(typeToFocus(press({ key: " " }), ctx({ active: element("pressable") }))).toBe(false)
    expect(typeToFocus(press({ key: " " }), ctx({ target: element("pressable") }))).toBe(false)
    expect(typeToFocus(press({ key: "k" }), ctx({ active: element("pressable") }))).toBe(true)
  })
})
