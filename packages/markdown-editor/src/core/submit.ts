import { insertNewline } from "@codemirror/commands"
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown"
import type { EditorView } from "@codemirror/view"

import { codeBlockEnter } from "./code-blocks"
import { codeBlockAt, fenceMarks } from "./shared/code"

// Enter in a message box, where Enter sends (like Slack): it only makes a new line where one is
// clearly wanted, in a fenced code block or a list.

// A line that opens a list item, possibly inside quotes: "- ", "* ", "+ ", "1. ", "2) ".
const LIST_ITEM = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/

// Enter on an empty item always ends the list. CodeMirror's default instead spaces out a
// two-item list, which in a message box would leave no way out of it short of Backspace.
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false })

const newline = (view: EditorView) => insertNewline(view)

/** Whether the caret is in a fenced code block, on any line but its closing fence. */
function inOpenFence(view: EditorView): boolean {
  const { state } = view
  const head = state.selection.main.head
  const block = codeBlockAt(state, head)
  if (block?.name !== "FencedCode") return false
  const closing = fenceMarks(block)[1]
  return !closing || state.doc.lineAt(head).number !== state.doc.lineAt(closing.from).number
}

/**
 * Shift+Enter in a message box: always a new line, carrying on a list or quote (an empty item
 * ends it) and the indentation of code.
 */
export function newlineContinue(view: EditorView): boolean {
  return codeBlockEnter(view) || continueMarkup(view) || newline(view)
}

/**
 * Enter in a message box: inside a fenced code block a new line; on a list item the next item,
 * or the end of the list when the item is empty; anywhere else `submit`.
 */
export function enterOrSubmit(view: EditorView, submit: () => void): boolean {
  if (inOpenFence(view)) return codeBlockEnter(view) || newline(view)
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  if (LIST_ITEM.test(line.text)) return continueMarkup(view) || newline(view)
  submit()
  return true
}
