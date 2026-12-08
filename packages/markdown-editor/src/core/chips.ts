import { RangeSetBuilder } from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"

import { inCode } from "./shared/code"

/** What to show as chips while the text stays plain: picked people and task keys. */
export interface Highlights {
  /** Names written as `@Name` that stand for a person, e.g. the people picked from suggestions. */
  mentions?: readonly string[]
  /** Task keys such as `WEB-12`. */
  tasks?: boolean
}

const mentionMark = Decoration.mark({ class: "cm-lp-mention" })
const taskMark = Decoration.mark({ class: "cm-lp-taskref" })

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The same shape the chat server links as a task: two to five capitals or digits, a dash, a number.
const TASK_KEY = "(?<![\\w/#-])[A-Z][A-Z0-9]{1,4}-[1-9]\\d{0,8}(?![\\w-])"

/** One pattern for everything highlighted; null when there is nothing to look for. */
export function highlightPattern({ mentions = [], tasks }: Highlights): RegExp | null {
  const parts: string[] = []
  const names = mentions.filter(Boolean)
  if (names.length) {
    // Longest first, so "@Ann Lee" wins over "@Ann"; a name ends where a word would.
    const sorted = [...names].sort((a, b) => b.length - a.length).map(escapeRegExp)
    parts.push(`(?<mention>@(?:${sorted.join("|")})(?![\\p{L}\\p{N}_]))`)
  }
  if (tasks) parts.push(`(?<task>${TASK_KEY})`)
  return parts.length ? new RegExp(parts.join("|"), "gu") : null
}

function build(view: EditorView, pattern: RegExp): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const { doc } = view.state
  // A line can reach into two visible ranges; the builder takes each line once, in order.
  let done = -1
  for (const { from, to } of view.visibleRanges) {
    for (let pos = Math.max(from, done + 1); pos <= to; ) {
      const line = doc.lineAt(pos)
      done = line.to
      for (const match of line.text.matchAll(pattern)) {
        const start = line.from + match.index
        const end = start + match[0].length
        // Code is shown as typed, like the server ignores mentions in it.
        if (inCode(view.state, start + 1)) continue
        builder.add(start, end, match.groups?.mention ? mentionMark : taskMark)
      }
      pos = line.to + 1
    }
  }
  return builder.finish()
}

/**
 * Marks `@Name` for the given people and task keys so they read as chips; the document keeps
 * the plain text. Rebuilt on every change: message-sized documents make that cheap, and it
 * keeps the code check right when a fence opens or closes elsewhere.
 */
export function highlights(config: Highlights) {
  const found = highlightPattern(config)
  if (!found) return []
  const pattern: RegExp = found
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view, pattern)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view, pattern)
      }
    },
    { decorations: (v) => v.decorations },
  )
}
