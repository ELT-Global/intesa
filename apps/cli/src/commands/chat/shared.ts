import { styleText } from "node:util"
import {
  type ChatAttachment,
  type ChatChannel,
  type ChatChannelSummary,
  type ChatMessage,
  isImageAttachment,
  MENTION_PATTERN,
  normalizeChannelName,
} from "@intesa/api/schemas"
import { relativeTime } from "@intesa/task-query"
import { z } from "zod"
import { channelNames, conversationNames } from "../../client/candidates"
import { links } from "../../client/links"
import { resolver } from "../../client/resolve"
import { CliError, notFound, usageError } from "../../output/errors"
import { renderMarkdown } from "../../output/markdown"
import type { Arg, Ctx } from "../../registry/define"
import { readBody } from "../task/shared"

// Naming conversations, channels and messages, and showing messages, for `chat` and `channel`.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type Shown<T> = T & { url: string }
export type ShownMessage = Shown<ChatMessage>

export const conversationArg = {
  name: "conversation",
  required: true,
  description:
    "A channel (general, #general, its id or link) or a person (@me, @email, @Name) for your direct conversation",
  complete: conversationNames,
} as const satisfies Arg

export const channelArg = {
  name: "channel",
  required: true,
  description: "A channel: its name (general or #general), its id or its web link",
  complete: channelNames,
} as const satisfies Arg

export const messageArg = {
  name: "message",
  required: true,
  description: "A message id, or its web link (…/chat/<conversation>?at=<seq>)",
} as const satisfies Arg

// `#general` for a channel, the other person's name for a direct conversation.
export const titleOf = (c: Pick<ChatChannel, "kind" | "name" | "otherUser">) =>
  c.kind === "channel" ? `#${c.name}` : (c.otherUser?.name ?? "Direct conversation")

// --- Links -----------------------------------------------------------------------------------

// A conversation's web link: …/w/<slug>/chat/<id>, with ?at=<seq> naming one of its messages.
function chatLink(ref: string): { channelId: string; seq?: number } | undefined {
  if (!/^https?:\/\//i.test(ref)) return undefined
  const url = URL.canParse(ref) ? new URL(ref) : undefined
  const channelId = url && /\/chat\/([0-9a-f-]{36})\/?$/i.exec(url.pathname)?.[1]
  if (!url || !channelId) {
    throw usageError(`the link "${ref}" does not point at a conversation (…/chat/<id>)`)
  }
  const at = url.searchParams.get("at")
  return { channelId, seq: at !== null && /^\d+$/.test(at) ? Number(at) : undefined }
}

// Adds `url` to conversations and messages of the current workspace, and makes the links of
// a message's files absolute.
export async function chatLinks(ctx: Ctx) {
  const [{ host }, { slug }] = await Promise.all([ctx.http(), resolver(ctx).workspace()])
  return {
    conversation: <C extends { id: string }>(c: C): Shown<C> => ({
      ...c,
      url: links.chat(host, slug, c.id),
    }),
    message: <M extends { channelId: string; seq: number; attachments?: ChatAttachment[] }>(
      m: M,
    ): Shown<M> => ({
      ...m,
      ...(m.attachments && {
        attachments: m.attachments.map((a) => ({ ...a, url: attachmentUrl(host, a) })),
      }),
      url: links.chat(host, slug, m.channelId, m.seq),
    }),
  }
}

// A file's absolute link; the API gives it from the root (/api/chat/attachments/<id>).
export const attachmentUrl = (host: string, a: Pick<ChatAttachment, "url">) =>
  a.url.startsWith("/") ? `${host}${a.url}` : a.url

// --- Loading ---------------------------------------------------------------------------------

// The caller's conversations in the workspace, with unread counts.
export async function listConversations(ctx: Ctx): Promise<ChatChannelSummary[]> {
  const { id: workspaceId } = await resolver(ctx).workspace()
  const { client } = await ctx.http()
  const res = await client.api.workspaces[":workspaceId"].chat.$get({ param: { workspaceId } })
  return (await res.json()).conversations
}

// Public channels of the workspace and the private ones the caller is in.
export async function browseChannels(ctx: Ctx) {
  const { id: workspaceId } = await resolver(ctx).workspace()
  const { client } = await ctx.http()
  const res = await client.api.workspaces[":workspaceId"].chat.channels.$get({
    param: { workspaceId },
  })
  return (await res.json()).channels
}

export async function getChannel(ctx: Ctx, channelId: string) {
  const { client } = await ctx.http()
  const res = await client.api.chat.channels[":channelId"].$get({ param: { channelId } })
  return res.json()
}

export type ChannelDetail = Awaited<ReturnType<typeof getChannel>>

// A channel by link, id or name (with or without `#`, any case). Direct conversations are
// not channels.
export async function findChannel(ctx: Ctx, ref: string): Promise<ChannelDetail> {
  const id = chatLink(ref)?.channelId ?? (UUID.test(ref) ? ref : undefined)
  if (id) {
    const detail = await getChannel(ctx, id)
    if (detail.channel.kind !== "channel") {
      throw usageError(`"${ref}" is a direct conversation, not a channel`)
    }
    return detail
  }
  const name = normalizeChannelName(ref)
  const list = await browseChannels(ctx)
  const found = list.find((c) => c.name === name)
  if (!found) {
    throw notFound(
      `no channel #${name} that you can see`,
      list.length
        ? `Channels: ${list.map((c) => c.name).join(", ")}.`
        : "Create one with `intesa channel create NAME`.",
    )
  }
  return getChannel(ctx, found.id)
}

// `@me`, `@email`, `@Name`, or an email without the `@`.
const isPerson = (ref: string) => ref.startsWith("@") || /^[^@\s]+@[^@\s]+$/.test(ref)

// A conversation: a channel as for findChannel, or a person, meaning the caller's direct
// conversation with them. With `open` a direct conversation that does not exist yet is
// started (the server makes it once); reads never start one.
export async function findConversation(
  ctx: Ctx,
  ref: string,
  opts: { open: boolean },
): Promise<ChatChannel> {
  if (!isPerson(ref)) {
    const link = chatLink(ref)
    if (link || UUID.test(ref)) {
      return (await getChannel(ctx, link?.channelId ?? ref)).channel
    }
    return (await findChannel(ctx, ref)).channel
  }
  const who = ref === "@me" ? "@me" : ref.replace(/^@/, "")
  const member = await resolver(ctx).member(who === "me" ? "@me" : who)
  const direct = (await listConversations(ctx)).find(
    (c) => c.kind === "direct" && c.otherUser?.id === member.userId,
  )
  if (direct) return direct
  if (!opts.open) {
    throw notFound(
      `you have no conversation with ${member.name} yet`,
      `Start one with \`intesa chat send @${member.email} "…"\`.`,
    )
  }
  const { id: workspaceId } = await resolver(ctx).workspace()
  const { client } = await ctx.http()
  const res = await client.api.workspaces[":workspaceId"].chat.direct.$post({
    param: { workspaceId },
    json: { userId: member.userId },
  })
  return (await res.json()).channel
}

// A message by id, or by its link; a link also finds the message itself, an id only its id
// (loadMessage fetches it when the message itself is needed).
export async function findMessage(
  ctx: Ctx,
  ref: string,
): Promise<{ id: string; message?: ChatMessage; conversation?: ChatChannel }> {
  const link = chatLink(ref)
  if (!link) {
    if (!UUID.test(ref)) throw usageError(`invalid message "${ref}": use its id or its web link`)
    return { id: ref }
  }
  if (link.seq === undefined) {
    throw usageError(`the link "${ref}" points at a conversation, not a message (no ?at=)`)
  }
  const { client } = await ctx.http()
  const res = await client.api.chat.channels[":channelId"].messages.$get({
    param: { channelId: link.channelId },
    query: { around: String(link.seq), limit: "1" },
  })
  const message = (await res.json()).messages.find((m) => m.seq === link.seq)
  if (!message) throw notFound(`no message ${link.seq} in that conversation`)
  return { id: message.id, message, conversation: (await getChannel(ctx, link.channelId)).channel }
}

// Most recent activity first, as the web's sidebar reads.
export const byActivity = (a: ChatChannelSummary, b: ChatChannelSummary) =>
  (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt)

// A message and its conversation, by link or id.
export async function loadMessage(
  ctx: Ctx,
  ref: string,
): Promise<{ message: ChatMessage; conversation: ChatChannel }> {
  const found = await findMessage(ctx, ref)
  if (found.message && found.conversation) {
    return { message: found.message, conversation: found.conversation }
  }
  const { client } = await ctx.http()
  const res = await client.api.chat.messages[":messageId"].$get({
    param: { messageId: found.id },
  })
  const { message, channel } = await res.json()
  return { message, conversation: channel }
}

// --- Mentions --------------------------------------------------------------------------------

// Fenced blocks and inline code, where nothing is a mention or a task (as on the server).
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:\n\1[^\n]*(?:\n|$)|$)|(`+)[\s\S]*?\2/gm

function outsideCode(text: string, transform: (part: string) => string) {
  let out = ""
  let last = 0
  for (const m of text.matchAll(CODE)) {
    out += transform(text.slice(last, m.index)) + m[0]
    last = m.index + m[0].length
  }
  return out + transform(text.slice(last))
}

// What people type for a mention: <@me>, <@email>, <@Name> or <@userId>.
const TYPED_MENTION = /<@([^<>\n]+?)>/g

// Rewrites typed mentions into the <@userId> the server stores, checking every one first: an
// unknown or ambiguous person is a usage error naming it, so nothing half-mentioned is sent.
export async function writeMentions(ctx: Ctx, body: string): Promise<string> {
  const refs = new Set<string>()
  outsideCode(body, (part) => {
    for (const m of part.matchAll(TYPED_MENTION)) refs.add(m[1] as string)
    return part
  })
  const ids = new Map<string, string>()
  for (const ref of refs) {
    if (UUID.test(ref)) continue
    const who = ref.trim().replace(/^@/, "")
    try {
      ids.set(ref, (await resolver(ctx).member(who.toLowerCase() === "me" ? "@me" : who)).userId)
    } catch (err) {
      if (!(err instanceof CliError) || (err.exitCode !== 2 && err.exitCode !== 5)) throw err
      throw usageError(
        `cannot mention <@${ref}>: ${err.message}`,
        "Mention people as <@me>, <@email> or <@Name> (a workspace member's exact name).",
      )
    }
  }
  if (ids.size === 0) return body
  return outsideCode(body, (part) =>
    part.replace(TYPED_MENTION, (token, ref: string) => {
      const id = ids.get(ref)
      return id ? `<@${id}>` : token
    }),
  )
}

// Who is who, for showing <@userId> as @Name: the workspace's members, then message authors
// (someone who has left the workspace).
export async function peopleNames(ctx: Ctx, messages: ChatMessage[] = []) {
  const names = new Map<string, string>()
  for (const m of messages) names.set(m.author.id, m.author.name)
  for (const m of await resolver(ctx).members()) names.set(m.userId, m.name)
  return names
}

export const showMentions = (body: string, names: Map<string, string>) =>
  outsideCode(body, (part) =>
    part.replace(
      new RegExp(MENTION_PATTERN.source, "g"),
      (_token, id: string) => `@${names.get(id) ?? "unknown"}`,
    ),
  )

// One line of a message for lists: mentions as names, whitespace collapsed.
export const preview = (body: string, names: Map<string, string>) =>
  showMentions(body, names)
    // List previews are cut at 200 characters by the server, sometimes inside a mention.
    .replace(/<@[0-9a-f-]*$/, "")
    .replace(/\s+/g, " ")
    .trim()

// --- Showing messages ------------------------------------------------------------------------

export const fileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`

// `📎 shot.png (image, 12.0 KB)`.
export const fileLine = (a: Pick<ChatAttachment, "name" | "mimeType" | "size">) =>
  `📎 ${a.name} (${isImageAttachment(a) ? "image, " : ""}${fileSize(a.size)})`

// A message of files alone, in one line: `📎 shot.png (+2)`.
export const filesPreview = (first: string, count: number) =>
  `📎 ${first}${count > 1 ? ` (+${count - 1})` : ""}`

// A message as a header (who, when), its body, its files and who pinned it. On a terminal the
// body is rendered Markdown and times are relative; otherwise the source and ISO times, so it
// reads the same anywhere.
export function messageBlock(
  ctx: Ctx,
  m: ChatMessage,
  opts: { names: Map<string, string>; raw?: boolean; where?: string },
) {
  const { mode } = ctx
  const dim = (s: string) => (mode.color ? styleText("dim", s) : s)
  const time = (at: string) => (mode.tty ? relativeTime(at) : at)
  const author = mode.color ? styleText("bold", m.author.name) : m.author.name
  const header = [
    opts.where,
    author,
    dim(time(m.createdAt)),
    // The seq, for --before and --after; a "#" would read as a channel.
    dim(`[${m.seq}]`),
    m.editedAt ? dim("(edited)") : undefined,
  ]
    .filter(Boolean)
    .join("  ")
  const text = showMentions(m.body, opts.names)
  // A message of files alone has no text.
  const body = !text.trim() ? "" : mode.tty && !opts.raw ? renderMarkdown(text, mode) : text
  const pinned = m.pinned
    ? dim(`📌 pinned${m.pinned.by ? ` by ${m.pinned.by.name}` : ""} ${time(m.pinned.at)}`)
    : undefined
  const lines = [
    ...(body.trim() ? body.trimEnd().split("\n") : []),
    ...(m.attachments ?? []).map(fileLine),
    ...(pinned ? [pinned] : []),
  ]
  const indented = lines.map((line) => (line ? `  ${line}` : line))
  return `${[header, ...indented].join("\n")}\n`
}

// --- Writing ---------------------------------------------------------------------------------

export const bodyFlags = {
  body: z
    .string()
    .optional()
    .meta({ short: "b", placeholder: "text", description: "The message (Markdown)" }),
  bodyFile: z.string().optional().meta({
    short: "F",
    placeholder: "file",
    description: "Read the message from a file (- for stdin)",
  }),
}

// The message from the positional text, -b or -F (only one), mentions rewritten. With
// `blank`, empty text is allowed (a message carrying files); without it, it is an error.
export async function messageBody(
  ctx: Ctx,
  text: string | undefined,
  flags: { body?: string; bodyFile?: string },
  opts: { blank?: "allowed" | "missing" } = {},
): Promise<string> {
  if (text !== undefined && (flags.body !== undefined || flags.bodyFile !== undefined)) {
    throw usageError("the text and --body/--body-file conflict: pass one")
  }
  const body = text ?? (await readBody(ctx, flags))
  if (body === undefined && opts.blank === "missing") return ""
  if (body === undefined || (!body.trim() && !opts.blank)) {
    throw usageError("nothing to send: give the text, -b TEXT or -F FILE")
  }
  return body.trim() ? writeMentions(ctx, body) : ""
}
