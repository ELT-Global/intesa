import type { Ref } from "react"
import type { Highlights } from "./core/chips"
import type { OpenMedia } from "./core/images"

/** Imperative control of the editor, the same whether CodeMirror or the textarea is mounted. */
export interface MarkdownEditorHandle {
  /**
   * Focuses the field. The first time (nothing focused or placed yet) the caret goes to the end
   * of the text; after that it stays where it was. Synchronous, so a keydown handler can call it
   * and the key's character still lands in the field.
   */
  focus(): void
  /** Replaces the whole text and places the caret (default: the end); reported as an edit. */
  setText(text: string, caret?: number): void
}

export interface MarkdownEditorProps {
  value: string
  /** Not needed when `readOnly`. */
  onChange?: (value: string) => void
  /** Accessible name, announced as the textbox label. */
  label: string
  placeholder?: string
  /** Shows the document rendered, with nothing to edit and no Markdown revealed at the caret. */
  readOnly?: boolean
  /** Hard cap on the document length; edits that would exceed it are rejected. */
  maxLength?: number
  autoFocus?: boolean
  /** Classes for the outer wrapper (sizing, scrolling). */
  className?: string
  /**
   * "chat": a compact message box with chat's text size and modest headings, growing up to
   * 240px and then scrolling.
   */
  variant?: "document" | "chat"
  /** Marks the focused field so a surrounding dialog leaves Escape to it. */
  keepsEscape?: boolean
  onKeyDown?: (event: React.KeyboardEvent) => void
  onFocus?: () => void
  onBlur?: () => void
  /**
   * Uploads a pasted or dropped image or video and resolves to its URL; the editor inserts it
   * as `![name](url)`. Without it, neither is accepted.
   */
  uploadImage?: (file: File) => Promise<string>
  /**
   * Opens a clicked picture or video, given every one the document shows and which was
   * clicked. Without it, a click places the caret on the Markdown and videos play in place.
   */
  onOpenMedia?: OpenMedia
  ref?: Ref<MarkdownEditorHandle>
  /** The caret (selection head) after typing or moving it. */
  onSelectionChange?: (caret: number) => void
  /**
   * Sees every key press before the editor does; return true to take it (its default is then
   * prevented). Not called while an IME composition is active.
   */
  onKey?: (event: KeyboardEvent) => boolean
  /**
   * Makes Enter send, like a chat box: Enter submits except inside a fenced code block or on a
   * list item (where it continues the list, or ends it on an empty item); Shift+Enter always
   * adds a line; Ctrl/Cmd+Enter submits from anywhere.
   */
  onSubmit?: () => void
  /** Sees a paste before the editor; return true when it was handled (nothing is inserted). */
  onPaste?: (event: ClipboardEvent) => boolean
  /**
   * Extra attributes for the editable element, e.g. the ARIA of a suggestion list it drives.
   * Changing them keeps the editor; undefined values are left out.
   */
  contentAttributes?: Readonly<Record<string, string | undefined>>
  /** Shows picked `@Name` mentions and task keys as chips. */
  highlights?: Highlights
}

/** The caret the editor takes over from the textarea it replaces; absent when that was unfocused. */
export interface Restore {
  from: number
  to: number
}

/** Props of the lazily loaded CodeMirror view. */
export interface EditorViewProps extends MarkdownEditorProps {
  restore: Restore | null
}
