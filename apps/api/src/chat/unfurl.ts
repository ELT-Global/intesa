import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import type { ChatEmbed } from "./schemas"

// Link previews ("embeds") for URLs in chat messages. The server fetches the page, because
// browsers cannot read other sites' pages, so the fetch is guarded: http(s) only, public
// addresses only (checked again on every redirect), a short timeout and a size cap.

export type Preview = Omit<ChatEmbed, "url">
// Resolves to the preview, or null when the URL has nothing to show or cannot be fetched.
export type FetchPreview = (url: string) => Promise<Preview | null>

const TIMEOUT_MS = 5000
const MAX_BYTES = 512 * 1024
const MAX_REDIRECTS = 3
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)\b/i

export const fetchPreview: FetchPreview = async (url) => {
  let current = url
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(current)
    if (!(await isPublicUrl(target))) return null
    const res = await fetch(target, {
      redirect: "manual",
      signal,
      headers: {
        // Sites send their Open Graph tags to link-preview bots.
        "user-agent": "Mozilla/5.0 (compatible; IntesaBot/1.0; link preview)",
        accept: "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5",
      },
    })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")
      await res.body?.cancel()
      if (!location) return null
      current = new URL(location, target).toString()
      continue
    }
    if (!res.ok) {
      await res.body?.cancel()
      return null
    }
    const type = res.headers.get("content-type") ?? ""
    if (IMAGE_TYPES.test(type)) {
      await res.body?.cancel()
      return { kind: "image", title: null, description: null, imageUrl: current, siteName: null }
    }
    if (!/text\/html|application\/xhtml/i.test(type)) {
      await res.body?.cancel()
      return null
    }
    return parsePreview(await readCapped(res, MAX_BYTES), current)
  }
  return null
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ""
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < max) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  await reader.cancel().catch(() => {})
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max))
}

// Open Graph and Twitter card tags, falling back to <title> and the description meta tag.
export function parsePreview(html: string, pageUrl: string): Preview | null {
  const headEnd = html.search(/<\/head>/i)
  const head = headEnd === -1 ? html : html.slice(0, headEnd)
  const meta = new Map<string, string>()
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = attributes(tag)
    const name = (attrs.property ?? attrs.name ?? "").toLowerCase()
    const content = attrs.content
    if (name && content !== undefined && !meta.has(name)) meta.set(name, decodeEntities(content))
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]
  const title = clean(
    meta.get("og:title") ?? meta.get("twitter:title") ?? (titleTag && decodeEntities(titleTag)),
    200,
  )
  const description = clean(
    meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"),
    300,
  )
  const image = meta.get("og:image") ?? meta.get("og:image:url") ?? meta.get("twitter:image")
  const siteName = clean(meta.get("og:site_name"), 80) ?? new URL(pageUrl).hostname
  if (!title && !description) return null
  return { kind: "page", title, description, imageUrl: absoluteHttpUrl(image, pageUrl), siteName }
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[(m[1] as string).toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? ""
  }
  return out
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code =
        e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole
    }
    return ENTITIES[e.toLowerCase()] ?? whole
  })
}

function clean(s: string | undefined, max: number): string | null {
  const t = s?.replace(/\s+/g, " ").trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

function absoluteHttpUrl(href: string | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href.trim(), base)
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null
  } catch {
    return null
  }
}

export async function isPublicUrl(url: URL): Promise<boolean> {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  if (url.username || url.password) return false
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (!host || host === "localhost" || host.endsWith(".localhost")) return false
  const addresses = isIP(host)
    ? [host]
    : await lookup(host, { all: true, verbatim: true }).then(
        (r) => r.map((a) => a.address),
        () => [],
      )
  return addresses.length > 0 && addresses.every(isPublicAddress)
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return isPublicV4(address)
  if (isIP(address) !== 6) return false
  const a = address.toLowerCase()
  // IPv4-mapped (::ffff:10.0.0.1) and the deprecated compatible form.
  const mapped = /^::(ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (mapped) return isPublicV4(mapped[2] as string)
  if (a === "::" || a === "::1") return false
  const first = Number.parseInt(a.split(":")[0] || "0", 16)
  // fc00::/7 unique local, fe80::/10 link local, ff00::/8 multicast, 2001:db8::/32 docs.
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00)
    return false
  if (a.startsWith("2001:db8:") || a.startsWith("64:ff9b:")) return false
  return true
}

function isPublicV4(address: string): boolean {
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number)
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false // carrier-grade NAT
  if (a === 169 && b === 254) return false // link local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  return true
}
