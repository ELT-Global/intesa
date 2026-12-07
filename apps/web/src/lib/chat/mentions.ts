import { MENTION_PATTERN, mentionToken } from "@intesa/api/schemas"

// Message bodies store mentions as <@userId>; the composer shows them as @Name. These helpers
// convert between the two and find what the person is typing a suggestion for.

/** Display name -> user id, for the mentions picked in the composer. */
export type MentionMap = Map<string, string>

// Fenced blocks and inline code spans, where nothing is converted (like the server, which
// ignores mentions inside code).
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g

function outsideCode(text: string, transform: (part: string) => string): string {
  return text
    .split(CODE)
    .map((part, i) => (i % 2 === 1 ? part : transform(part)))
    .join("")
}

const pattern = () => new RegExp(MENTION_PATTERN.source, "g")

/** <@id> -> @Name, for editing a sent message; also returns the map to convert it back. */
export function toDisplay(
  body: string,
  nameOf: (userId: string) => string | undefined,
): { text: string; mentions: MentionMap } {
  const mentions: MentionMap = new Map()
  const text = outsideCode(body, (part) =>
    part.replace(pattern(), (token, id: string) => {
      const name = nameOf(id)
      if (!name) return token
      mentions.set(name, id)
      return `@${name}`
    }),
  )
  return { text, mentions }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** @Name -> <@id> for the names picked from suggestions; other @words are left as typed. */
export function toWire(text: string, mentions: MentionMap): string {
  if (mentions.size === 0) return text
  // Longest first, so "@Ann Lee" wins over "@Ann".
  const names = [...mentions.keys()].sort((a, b) => b.length - a.length)
  const re = new RegExp(`@(${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`, "gu")
  return outsideCode(text, (part) =>
    part.replace(re, (whole, name: string) => {
      const id = mentions.get(name)
      return id ? mentionToken(id) : whole
    }),
  )
}

/** The mentions of a body as plain @Name text, without Markdown, for one-line previews. */
export function previewText(body: string, nameOf: (userId: string) => string | undefined) {
  return (
    body
      .replace(pattern(), (_token, id: string) => `@${nameOf(id) ?? "someone"}`)
      // Previews from the server are cut at 200 characters, sometimes inside a mention.
      .replace(/<@[0-9a-f-]*$/, "")
      .replace(/```[^\n]*\n?/g, "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/\s+/g, " ")
      .trim()
  )
}

export type Trigger = {
  kind: "mention" | "task"
  /** Where the trigger character is. */
  start: number
  /** What has been typed after it, up to the caret. */
  query: string
}

const BOUNDARY = /[\s([{"'>]/

/**
 * What is being typed at the caret: "@na" asks for people (names can hold spaces, so up to two
 * are allowed), "#WEB-1" or "#login" asks for tasks. Null when neither applies.
 */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  for (let i = before.length - 1; i >= 0 && before.length - i <= 40; i--) {
    const ch = before[i] as string
    if (ch === "\n") return null
    if (ch !== "@" && ch !== "#") continue
    if (i > 0 && !BOUNDARY.test(before[i - 1] as string)) return null
    const query = before.slice(i + 1)
    if (ch === "@") {
      if (/^\s/.test(query) || (query.match(/\s/g)?.length ?? 0) > 2) return null
      return { kind: "mention", start: i, query }
    }
    // "# " starts a Markdown heading, and tasks are only looked up once something is typed.
    if (query.length === 0 || /\s/.test(query)) return null
    return { kind: "task", start: i, query }
  }
  return null
}

/** Replaces the trigger and its query with `insert` and a space; returns the new caret too. */
export function applyCompletion(
  text: string,
  trigger: Trigger,
  caret: number,
  insert: string,
): { text: string; caret: number } {
  const after = text.slice(caret)
  const spaced = after.startsWith(" ") ? insert : `${insert} `
  const next = text.slice(0, trigger.start) + spaced + after
  return { text: next, caret: trigger.start + spaced.length + (spaced === insert ? 1 : 0) }
}

/** Members whose name (any word of it) or email starts with the query. */
export function matchPeople<T extends { name: string; email: string }>(
  people: readonly T[],
  query: string,
  limit = 8,
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return people.slice(0, limit)
  const starts = (s: string) =>
    s.toLowerCase().startsWith(q) ||
    s
      .toLowerCase()
      .split(/\s+/)
      .some((w) => w.startsWith(q))
  return people.filter((p) => starts(p.name) || p.email.toLowerCase().startsWith(q)).slice(0, limit)
}

/** The part of `text` around the first match of `query`, split so the match can be marked. */
export function snippet(
  text: string,
  query: string,
  radius = 60,
): { before: string; match: string; after: string } {
  const q = query.trim()
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (at < 0) {
    const clipped = text.length > radius * 2 ? `${text.slice(0, radius * 2).trimEnd()}…` : text
    return { before: clipped, match: "", after: "" }
  }
  const from = Math.max(0, at - radius)
  const to = Math.min(text.length, at + q.length + radius)
  return {
    before: (from > 0 ? "…" : "") + text.slice(from, at).trimStart(),
    match: text.slice(at, at + q.length),
    after: text.slice(at + q.length, to).trimEnd() + (to < text.length ? "…" : ""),
  }
}
