import { z } from "zod"
import type { Db } from "../db"
import { githubGet, type PrRef } from "./client"
import { workspaceWebhook } from "./settings"

export type MediaKind = "image" | "video"
type Media = { kind: MediaKind; src: string; alt: string | null }

// An image or video in a linked PR's description. Intesa keeps no copy: `src` is GitHub's own
// address, which for a private repository is signed and stops working after a few minutes, so
// it is asked for again whenever it is shown.
export type PullRequestImage = Media & {
  pullRequestId: string
  repo: string
  number: number
}

// Where GitHub serves the images and videos in a rendered description: a public repository's
// uploads (github.com/user-attachments, which redirects to a public copy), a private one's
// (signed on githubusercontent.com), and other sites' images through its camo proxy. Anything
// else in an <img> or a <video> is not shown.
const GITHUB_IMAGE_HOST =
  /^https:\/\/(([\w-]+\.)*githubusercontent\.com\/|github\.com\/user-attachments\/assets\/)/i

// An <img>, or a <video> with what it holds: its address is on the tag or on a <source> inside.
const MEDIA_TAG = /<img\b[^>]*>|<video\b[^>]*>(?:[\s\S]*?<\/video>)?/gi
const SOURCE_TAG = /<source\b[^>]*>/i
const attr = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined)

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
}
const decode = (value: string) =>
  value.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e) => ENTITIES[e] ?? "")

// The images and videos in GitHub's rendering of a description, in order and each once.
export function imagesInHtml(html: string): Media[] {
  const seen = new Set<string>()
  const media: Media[] = []
  for (const [match] of html.matchAll(MEDIA_TAG)) {
    const kind: MediaKind = /^<video/i.test(match) ? "video" : "image"
    const tag = match.slice(0, match.indexOf(">") + 1)
    // src is what GitHub serves the file from (camo, or a signed upload); data-canonical-src,
    // where the author linked to, may not load from here.
    const raw =
      attr(tag, "src") ?? (kind === "video" ? attr(SOURCE_TAG.exec(match)?.[0] ?? "", "src") : "")
    const src = decode(raw ?? "")
    if (!GITHUB_IMAGE_HOST.test(src) || seen.has(src)) continue
    seen.add(src)
    const alt = decode(attr(tag, "alt") ?? "").trim()
    // GitHub's uploader names every screenshot "image".
    media.push({ kind, src, alt: alt && alt !== "image" ? alt : null })
  }
  return media
}

const renderedPullRequest = z.object({ body_html: z.string().nullish() })

// The images in one PR's description, rendered by GitHub so that a private repository's
// uploads come back with addresses the browser can load. Undefined when GitHub could not say.
export async function fetchPullRequestImages(
  ref: PrRef,
  token: string | null | undefined,
  signal?: AbortSignal,
) {
  const res = await githubGet(`repos/${ref.repo}/pulls/${ref.number}`, token, signal, {
    accept: "application/vnd.github.full+json",
  })
  if (!res?.ok) return undefined
  const parsed = renderedPullRequest.safeParse(await res.json().catch(() => null))
  return parsed.success ? imagesInHtml(parsed.data.body_html ?? "") : undefined
}

// The images in the descriptions of a task's pull requests, PR by PR in the order they were
// linked. A PR GitHub could not be asked about is left out rather than failing the rest.
export async function taskPullRequestImages(
  db: Db,
  task: { id: string; workspaceId: string },
  signal?: AbortSignal,
): Promise<PullRequestImage[]> {
  const prs = await db
    .selectFrom("taskPullRequests")
    .select(["id", "repo", "number"])
    .where("taskId", "=", task.id)
    .orderBy("createdAt")
    .orderBy("id")
    .execute()
  if (prs.length === 0) return []
  const token = (await workspaceWebhook(db, task.workspaceId))?.token
  const found = await Promise.all(
    prs.map(async (pr) =>
      ((await fetchPullRequestImages(pr, token, signal)) ?? []).map((image) => ({
        pullRequestId: pr.id,
        repo: pr.repo,
        number: pr.number,
        ...image,
      })),
    ),
  )
  return found.flat()
}
