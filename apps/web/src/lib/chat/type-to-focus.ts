// Slack-style typing on the chat page: a key pressed while nothing in particular has focus goes
// to the message box, so a click on the conversation does not cost the next keystroke.

/** Where someone is already typing. */
export const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable=false])"
/** Inside a dialog, menu, popover or list that handles its own keys. */
export const INSIDE_OVERLAY =
  "[role=dialog], [aria-modal=true], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]"
/** Controls that Space presses. */
export const PRESSABLE =
  "button, a[href], summary, [role=button], [role=link], [role=checkbox], [role=switch], [role=tab], [role=menuitem], [role=option]"

type Closest = { closest(selector: string): unknown }

export type TypeToFocusContext = {
  /** The event's target and the focused element (either may be the page itself). */
  target: Closest | null
  active: Closest | null
  /** Some text is selected: the person may be about to copy it. */
  selected: boolean
  /** A dialog, menu or popover is open somewhere on the page. */
  overlayOpen: boolean
}

type KeyPress = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "isComposing" | "defaultPrevented" | "getModifierState"
>

/**
 * Whether this key press should move focus to the message box before it lands: a printable
 * character (Shift and AltGr allowed), or a paste, made while no field, dialog or menu has
 * focus and no text is selected.
 */
export function typeToFocus(e: KeyPress, ctx: TypeToFocusContext): boolean {
  if (e.defaultPrevented || e.isComposing || e.key === "Process") return false
  const altGr = e.getModifierState("AltGraph")
  const paste = e.key.toLowerCase() === "v" && (e.ctrlKey || e.metaKey) && !e.altKey
  const printable = e.key.length === 1 && (altGr || !(e.ctrlKey || e.metaKey || e.altKey))
  if (!paste && !printable) return false
  if (ctx.selected || ctx.overlayOpen) return false
  for (const el of [ctx.target, ctx.active]) {
    if (!el) continue
    if (el.closest(EDITABLE) || el.closest(INSIDE_OVERLAY)) return false
    if (e.key === " " && el.closest(PRESSABLE)) return false
  }
  return true
}

/** The page's side of the context, read from the live document. */
export function documentContext(e: KeyboardEvent): TypeToFocusContext {
  const selection = window.getSelection()
  const isElement = (v: unknown): v is Element => v instanceof Element
  return {
    target: isElement(e.target) ? e.target : null,
    active: document.activeElement,
    selected: !!selection && selection.rangeCount > 0 && !selection.isCollapsed,
    overlayOpen: !!document.querySelector(
      "[role=dialog], [role=alertdialog], [role=menu], [data-radix-popper-content-wrapper]",
    ),
  }
}
