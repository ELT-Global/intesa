import { MENTION_PATTERN } from "./schemas"

// What a message body refers to. Code (fenced blocks and inline spans) is skipped, so a key or
// URL inside an example is not treated as a reference.

const FENCED = /^(```|~~~)[^\n]*\n[\s\S]*?(?:\n\1[^\n]*(?:\n|$)|$)/gm
const INLINE_CODE = /(`+)[\s\S]*?\1/g

export function withoutCode(body: string): string {
  return body.replace(FENCED, " ").replace(INLINE_CODE, " ")
}

export function mentionedUserIds(body: string): string[] {
  return unique([...withoutCode(body).matchAll(MENTION_PATTERN)].map((m) => m[1] as string))
}

// Upper case only (WEB-12), so ordinary words with numbers ("utf-8") are not mistaken for keys.
const TASK_KEY = /(?<![\w/#-])([A-Z][A-Z0-9]{1,4})-([1-9]\d{0,8})(?![\w-])/g

export function taskKeys(body: string): { projectKey: string; number: number }[] {
  const seen = new Set<string>()
  const keys: { projectKey: string; number: number }[] = []
  for (const m of withoutCode(body).matchAll(TASK_KEY)) {
    const key = `${m[1]}-${m[2]}`
    if (seen.has(key)) continue
    seen.add(key)
    keys.push({ projectKey: m[1] as string, number: Number(m[2]) })
  }
  return keys
}

const URL_PATTERN = /\bhttps?:\/\/[^\s<>()[\]"'`]+/gi
// Punctuation that ends a sentence rather than the URL.
const TRAILING = /[.,;:!?*_~]+$/

// http(s) links in the body, in order, without duplicates; at most `max`.
export function linkUrls(body: string, max = 3): string[] {
  const urls: string[] = []
  for (const m of withoutCode(body).matchAll(URL_PATTERN)) {
    const raw = m[0].replace(TRAILING, "")
    let url: string
    try {
      url = new URL(raw).toString()
    } catch {
      continue
    }
    if (!urls.includes(url)) urls.push(url)
    if (urls.length === max) break
  }
  return urls
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)]
}
