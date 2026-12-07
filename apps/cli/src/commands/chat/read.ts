import {
  CHAT_PAGE_MAX,
  type ChatChannel,
  type ChatChannelSummary,
  type ChatMessage,
} from "@intesa/api/schemas"
import { relativeTime } from "@intesa/task-query"
import { z } from "zod"
import { resolver } from "../../client/resolve"
import { usageError } from "../../output/errors"
import { section } from "../../output/render"
import { formatTable } from "../../output/table"
import { defineCommand } from "../../registry/define"
import {
  byActivity,
  chatLinks,
  conversationArg,
  filesPreview,
  findConversation,
  listConversations,
  messageBlock,
  peopleNames,
  preview,
  type Shown,
  type ShownMessage,
  titleOf,
} from "./shared"

// One line for a message in a list: its text, else its files; 📌 when pinned.
function messageLine(
  m: Pick<ChatMessage, "body" | "attachments" | "pinned">,
  names: Map<string, string>,
) {
  const text = preview(m.body, names)
  const [first] = m.attachments
  const files = first ? filesPreview(first.name, m.attachments.length) : ""
  return [m.pinned ? "📌" : "", text, files].filter(Boolean).join(" ")
}

// The newest message of a conversation: its text, or for files alone the first one's name.
function lastLine(
  last: NonNullable<ChatChannelSummary["lastMessage"]>,
  names: Map<string, string>,
) {
  const text = preview(last.body, names)
  if (text || !last.attachmentCount) return text
  return filesPreview(last.firstAttachmentName ?? "file", last.attachmentCount)
}

export const list = defineCommand({
  name: "list",
  aliases: ["ls"],
  summary: "List your conversations with what is unread",
  description:
    "List the channels you are in and your direct conversations, the most recent first, with\n" +
    "how many messages by others you have not read, how many of those mention you, and the\n" +
    "newest message. --json adds `title` (#name, or the other person's name) and `url`.",
  flags: z.object({
    unread: z
      .boolean()
      .default(false)
      .meta({ description: "Only conversations with unread messages" }),
  }),
  context: ["workspace"],
  output: "chatConversation",
  examples: [
    "intesa chat list",
    "intesa chat list --unread --json --fields title,unread,mentions,url",
  ],
  async run(ctx, _args, flags) {
    const link = await chatLinks(ctx)
    return (await listConversations(ctx))
      .filter((c) => !flags.unread || c.unread > 0)
      .sort(byActivity)
      .map((c) => link.conversation({ ...c, title: titleOf(c) }))
  },
  async human(ctx, conversations) {
    if (conversations.length === 0) {
      ctx.stderr("No conversations.\n")
      return ""
    }
    const names = await peopleNames(ctx)
    const { tty } = ctx.mode
    const rows = conversations.map((c) => {
      const last = c.lastMessage
      return {
        conversation: c.title,
        unread: c.unread || (tty ? "" : 0),
        mentions: c.mentions || (tty ? "" : 0),
        last: last ? `${names.get(last.authorId) ?? "unknown"}: ${lastLine(last, names)}` : "",
        when: last ? (tty ? relativeTime(last.createdAt) : last.createdAt) : "",
      }
    })
    return formatTable(rows, ["conversation", "unread", "mentions", "when", "last"], {
      tty,
      width: ctx.mode.width,
      color: ctx.mode.color,
    })
  },
})

// The JSON is the messages; the conversation and whether there is more ride along on the
// array (JSON.stringify skips them) for the text format's header.
type Page = ShownMessage[] & { conversation: Shown<ChatChannel>; hasOlder: boolean }

function pageNumber(flag: string, value: number | undefined) {
  if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
    throw usageError(`--${flag} takes a message's seq, a whole number`)
  }
  return value === undefined ? undefined : String(value)
}

export const view = defineCommand({
  name: "view",
  summary: "Show a conversation's latest messages",
  description:
    "Show a conversation and its latest messages, oldest first: by default the newest 20, at\n" +
    `most ${CHAT_PAGE_MAX}. --before SEQ pages back and --after SEQ forward from a message's seq.\n` +
    "Mentions show as @Name and, on a terminal, messages are rendered Markdown (--raw prints\n" +
    "the source). A message's files are listed under it (📎) and a pinned one is marked (📌).\n" +
    "Viewing does not mark anything read; `chat mark-read` does. --json prints the messages,\n" +
    "each with its `url`, `attachments` and `pinned`; mentions in `body` stay <@userId>.",
  args: [conversationArg],
  flags: z.object({
    limit: z
      .number()
      .default(20)
      .meta({ short: "n", placeholder: "count", description: "How many messages" }),
    before: z
      .number()
      .optional()
      .meta({ placeholder: "seq", description: "Only messages older than this seq" }),
    after: z
      .number()
      .optional()
      .meta({ placeholder: "seq", description: "Only messages newer than this seq" }),
    raw: z
      .boolean()
      .default(false)
      .meta({ description: "Print messages as Markdown, without rendering them" }),
  }),
  context: ["workspace"],
  output: "chatMessage",
  paged: true,
  examples: [
    "intesa chat view general",
    "intesa chat view @mei@example.com -n 50",
    "intesa chat view general --before 120 --json --fields seq,author,body,createdAt",
  ],
  async run(ctx, { conversation: ref }, flags): Promise<Page> {
    if (!Number.isInteger(flags.limit) || flags.limit < 1 || flags.limit > CHAT_PAGE_MAX) {
      throw usageError(`--limit must be a whole number from 1 to ${CHAT_PAGE_MAX}`)
    }
    if (flags.before !== undefined && flags.after !== undefined) {
      throw usageError("--before and --after conflict: pass one")
    }
    const before = pageNumber("before", flags.before)
    const after = pageNumber("after", flags.after)
    const conversation = await findConversation(ctx, ref, { open: false })
    const { client } = await ctx.http()
    const res = await client.api.chat.channels[":channelId"].messages.$get({
      param: { channelId: conversation.id },
      query: {
        limit: String(flags.limit),
        ...(before !== undefined && { before }),
        ...(after !== undefined && { after }),
      },
    })
    const page = await res.json()
    const link = await chatLinks(ctx)
    return Object.assign(page.messages.map(link.message), {
      conversation: link.conversation(conversation),
      hasOlder: page.hasOlder,
    })
  },
  async human(ctx, page, flags) {
    const { mode } = ctx
    const c = page.conversation
    const about = [
      c.description,
      [
        c.kind === "channel"
          ? `${c.visibility} channel, ${c.memberCount} member${c.memberCount === 1 ? "" : "s"}`
          : "Direct conversation",
        c.pinCount > 0 ? `${c.pinCount} pinned (intesa chat pins ${c.id})` : undefined,
      ]
        .filter(Boolean)
        .join(", "),
    ].filter(Boolean)
    const head = section(mode, titleOf(c), `${c.url}\n${about.join("\n")}\n`)
    const [first] = page
    const older =
      page.hasOlder && first
        ? `Older messages: intesa chat view ${c.id} --before ${first.seq}\n`
        : ""
    if (page.length === 0) return `${head}\nNo messages.\n`
    const names = await peopleNames(ctx, page)
    const messages = page.map((m) => messageBlock(ctx, m, { names, raw: flags.raw }))
    return [head, older, messages.join("\n")].filter(Boolean).join("\n")
  },
})

export const search = defineCommand({
  name: "search",
  summary: "Search messages",
  description:
    "Find messages containing the text (any case) in the conversations you can read: yours\n" +
    "and the workspace's public channels. The newest 50 first. --in limits it to one\n" +
    "conversation. --json adds each message's `url` and `conversation` (its title).",
  args: [{ name: "query", required: true, description: "Text to look for" }],
  flags: z.object({
    in: z.string().optional().meta({
      placeholder: "conversation",
      description: "Only this conversation: a channel or @person",
    }),
  }),
  context: ["workspace"],
  output: "chatSearchHit",
  examples: [
    'intesa chat search "release notes"',
    "intesa chat search deploy --in general --json --fields conversation,author,body,url",
  ],
  async run(ctx, { query }, flags) {
    if (!query.trim()) throw usageError("give some text to search for")
    const channelId = flags.in
      ? (await findConversation(ctx, flags.in, { open: false })).id
      : undefined
    const { id: workspaceId } = await resolver(ctx).workspace()
    const { client } = await ctx.http()
    const res = await client.api.workspaces[":workspaceId"].chat.search.$get({
      param: { workspaceId },
      query: { q: query, ...(channelId && { channelId }) },
    })
    const link = await chatLinks(ctx)
    return (await res.json()).results.map(({ message, channel }) =>
      link.message({ ...message, conversation: titleOf(channel) }),
    )
  },
  async human(ctx, hits) {
    if (hits.length === 0) {
      ctx.stderr("No messages found.\n")
      return ""
    }
    const names = await peopleNames(ctx, hits)
    const { tty } = ctx.mode
    const rows = hits.map((h) => ({
      conversation: h.conversation,
      author: h.author.name,
      when: tty ? relativeTime(h.createdAt) : h.createdAt,
      message: messageLine(h, names),
    }))
    return formatTable(rows, ["conversation", "author", "when", "message"], {
      tty,
      width: ctx.mode.width,
      color: ctx.mode.color,
    })
  },
})

export const markRead = defineCommand({
  name: "mark-read",
  summary: "Mark a conversation read",
  description:
    "Mark a conversation read up to its newest message, as opening it in the web app does, so\n" +
    "it no longer counts as unread. Running it again changes nothing.",
  args: [conversationArg],
  context: ["workspace"],
  output: "chatRead",
  examples: ["intesa chat mark-read general", "intesa chat mark-read @mei@example.com"],
  async run(ctx, { conversation: ref }) {
    const conversation = await findConversation(ctx, ref, { open: false })
    const { client } = await ctx.http()
    await client.api.chat.channels[":channelId"].read.$post({
      param: { channelId: conversation.id },
      json: { seq: conversation.lastSeq },
    })
    const title = titleOf(conversation)
    ctx.done(`Marked ${title} read`)
    const link = await chatLinks(ctx)
    return link.conversation({ id: conversation.id, title, lastReadSeq: conversation.lastSeq })
  },
  human: () => "",
})
