// A remark plugin that turns <@userId> into mention chips and task keys (WEB-12) into task chips.
// It rewrites mdast text nodes into spans marked with data attributes, which the renderer's
// `span` component draws; code, links and raw HTML are left as they are.

export type ChatSegment =
  | { type: "text"; value: string }
  | { type: "mention"; userId: string }
  | { type: "task"; key: string }

const MENTION = /<@([0-9a-f-]{36})>/g
// Upper case only, like the server (apps/api/src/chat/text.ts), so "utf-8" is not a key.
const TASK_KEY = /(?<![\w/#-])([A-Z][A-Z0-9]{1,4}-[1-9]\d{0,8})(?![\w-])/g

/** Splits text into plain runs, mentions, and the task keys listed in `taskKeys`. */
export function splitChatText(value: string, taskKeys: ReadonlySet<string>): ChatSegment[] {
  const marks: { at: number; length: number; segment: ChatSegment }[] = []
  for (const m of value.matchAll(MENTION)) {
    marks.push({
      at: m.index,
      length: m[0].length,
      segment: { type: "mention", userId: m[1] as string },
    })
  }
  if (taskKeys.size > 0) {
    for (const m of value.matchAll(TASK_KEY)) {
      const key = m[1] as string
      if (!taskKeys.has(key)) continue
      // A key cannot sit inside a mention token (they are hex), but stay safe.
      if (marks.some((x) => m.index < x.at + x.length && x.at < m.index + key.length)) continue
      marks.push({ at: m.index, length: key.length, segment: { type: "task", key } })
    }
  }
  if (marks.length === 0) return [{ type: "text", value }]
  marks.sort((a, b) => a.at - b.at)
  const out: ChatSegment[] = []
  let pos = 0
  for (const mark of marks) {
    if (mark.at > pos) out.push({ type: "text", value: value.slice(pos, mark.at) })
    out.push(mark.segment)
    pos = mark.at + mark.length
  }
  if (pos < value.length) out.push({ type: "text", value: value.slice(pos) })
  return out
}

/** The few mdast fields this plugin touches (the full types are not a dependency here). */
export type MdNode = {
  type: string
  value?: string
  children?: MdNode[]
  data?: { hName?: string; hProperties?: Record<string, string> }
}

const SKIP = new Set(["code", "inlineCode", "link", "linkReference", "html", "definition"])

function toNodes(segments: ChatSegment[]): MdNode[] {
  return segments.map((s): MdNode => {
    if (s.type === "text") return { type: "text", value: s.value }
    // A text node with hName becomes an element wrapping that text (mdast-util-to-hast).
    return s.type === "mention"
      ? {
          type: "text",
          value: s.userId,
          data: { hName: "span", hProperties: { dataMention: s.userId } },
        }
      : { type: "text", value: s.key, data: { hName: "span", hProperties: { dataTask: s.key } } }
  })
}

/** Rewrites the tree in place (exported for tests; `remarkChat` is the plugin). */
export function transformChatTree(tree: MdNode, taskKeys: ReadonlySet<string>) {
  const walk = (node: MdNode) => {
    if (!node.children) return
    const next: MdNode[] = []
    for (const child of node.children) {
      if (child.type === "text" && !child.data && child.value) {
        next.push(...toNodes(splitChatText(child.value, taskKeys)))
      } else {
        if (!SKIP.has(child.type)) walk(child)
        next.push(child)
      }
    }
    node.children = next
  }
  walk(tree)
}

export function remarkChat(options: { taskKeys: ReadonlySet<string> }) {
  return (tree: MdNode) => transformChatTree(tree, options.taskKeys)
}
