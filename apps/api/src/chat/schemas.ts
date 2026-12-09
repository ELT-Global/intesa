import { z } from "zod"

// Shared with clients through @intesa/api/schemas: only zod may be imported here.

export const CHANNEL_VISIBILITIES = ["public", "private"] as const
export type ChannelVisibility = (typeof CHANNEL_VISIBILITIES)[number]

export const CHAT_MESSAGE_MAX = 8000
export const CHANNEL_NAME_MAX = 80
// How many messages one page of a conversation holds at most.
export const CHAT_PAGE_MAX = 100

// Channel names are lower case words joined by dashes or underscores (#design-review).
// Spaces and dots typed into the name become dashes.
export const CHANNEL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/
export const normalizeChannelName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[\s.]+/g, "-")

// How many messages a conversation can have pinned at once.
export const CHAT_PINS_MAX = 50

export const CHAT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
// Videos may be larger: a short screen recording is easily past 10 MB.
export const CHAT_VIDEO_MAX_BYTES = 25 * 1024 * 1024
// The limits, for help and hints.
export const CHAT_SIZE_LIMITS = `${CHAT_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB each, videos ${CHAT_VIDEO_MAX_BYTES / (1024 * 1024)} MB`
// Attachments one message carries at most.
export const CHAT_ATTACHMENTS_MAX = 10

// The files a message can carry, by extension, with the type they are served as. The server
// decides the type from the extension and checks the bytes; a browser's type is never trusted.
// Raster images only: SVG can carry script.
export const CHAT_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  zip: "application/zip",
}

// For the `accept` attribute of a file picker.
export const CHAT_ATTACHMENT_ACCEPT = Object.keys(CHAT_ATTACHMENT_TYPES)
  .map((ext) => `.${ext}`)
  .join(",")

// The type an attachment named `name` is stored as, if it is one chat takes.
export const chatAttachmentType = (name: string): string | undefined => {
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
  return Object.hasOwn(CHAT_ATTACHMENT_TYPES, ext) ? CHAT_ATTACHMENT_TYPES[ext] : undefined
}

// Images and videos are shown in the message; other files are listed for download.
export const isImageAttachment = (a: { mimeType: string }) => a.mimeType.startsWith("image/")
export const isVideoAttachment = (a: { mimeType: string }) => a.mimeType.startsWith("video/")
export const isMediaAttachment = (a: { mimeType: string }) =>
  isImageAttachment(a) || isVideoAttachment(a)

// The largest an attachment of `mimeType` may be.
export const chatAttachmentMaxBytes = (mimeType: string) =>
  isVideoAttachment({ mimeType }) ? CHAT_VIDEO_MAX_BYTES : CHAT_ATTACHMENT_MAX_BYTES

// A mention is written <@userId> in a message body; clients show the person's name.
export const MENTION_PATTERN = /<@([0-9a-f-]{36})>/g
export const mentionToken = (userId: string) => `<@${userId}>`

const channelName = z
  .string()
  .transform(normalizeChannelName)
  .pipe(
    z
      .string()
      .min(1, "Name the channel")
      .max(CHANNEL_NAME_MAX)
      .regex(CHANNEL_NAME_PATTERN, "Use letters, numbers, dashes and underscores"),
  )
const description = z.string().trim().max(500)

export const createChannelBody = z.object({
  name: channelName,
  description: description.optional(),
  visibility: z.enum(CHANNEL_VISIBILITIES),
  // Workspace members to add besides the creator.
  memberIds: z.array(z.uuid()).max(500).optional(),
})

export const patchChannelBody = z.object({
  name: channelName.optional(),
  description: description.nullable().optional(),
  visibility: z.enum(CHANNEL_VISIBILITIES).optional(),
})

export const directBody = z.object({ userId: z.uuid() })
export const addChannelMembersBody = z.object({ userIds: z.array(z.uuid()).min(1).max(500) })

export const sendMessageBody = z
  .object({
    // May be empty when the message carries attachments.
    body: z.string().max(CHAT_MESSAGE_MAX),
    // Chosen by the sender; sending again with the same id returns the first message.
    clientId: z.string().min(1).max(64).optional(),
    // Uploaded to the conversation beforehand and not sent yet.
    attachmentIds: z.array(z.uuid()).max(CHAT_ATTACHMENTS_MAX).optional(),
  })
  .refine((m) => m.body.trim().length > 0 || (m.attachmentIds?.length ?? 0) > 0, {
    message: "Write a message",
    path: ["body"],
  })
// May be emptied only while the message keeps attachments (the route checks).
export const editMessageBody = z.object({ body: z.string().max(CHAT_MESSAGE_MAX) })

// Files one person may have uploaded to a conversation and not sent yet.
export const CHAT_PENDING_ATTACHMENTS_MAX = 20

export const attachmentQuery = z.object({
  // 1 sends images and PDFs as downloads too.
  download: z.enum(["0", "1"]).optional(),
})

const seq = z.coerce.number().int().min(0)
export const listMessagesQuery = z.object({
  // Older than this seq.
  before: seq.optional(),
  // Newer than this seq.
  after: seq.optional(),
  // Centred on this seq (for jumping to a search result).
  around: seq.optional(),
  limit: z.coerce.number().int().min(1).max(CHAT_PAGE_MAX).default(50),
})

export const markReadBody = z.object({ seq: z.number().int().min(0) })

export const chatSearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  channelId: z.uuid().optional(),
})

export type ChatUser = { id: string; name: string; avatarUrl: string | null }

export type ChatTaskRef = {
  id: string
  key: string
  title: string
  status: string
  projectId: string
}

export type ChatEmbed = {
  url: string
  kind: "page" | "image"
  title: string | null
  description: string | null
  imageUrl: string | null
  siteName: string | null
}

// A file on a message (or uploaded for one not sent yet). `url` serves the bytes: images and
// PDFs inline, other files as downloads; add ?download=1 to download any of them.
export type ChatAttachment = {
  id: string
  name: string
  mimeType: string
  size: number
  url: string
}

export type ChatMessage = {
  id: string
  channelId: string
  seq: number
  // Empty when the message is only attachments.
  body: string
  clientId: string | null
  author: ChatUser
  createdAt: string
  editedAt: string | null
  // User ids mentioned in the body.
  mentions: string[]
  // Tasks the body names by key (WEB-12), as they are now.
  tasks: ChatTaskRef[]
  embeds: ChatEmbed[]
  // In upload order.
  attachments: ChatAttachment[]
  // `by` is null once the person who pinned it is gone.
  pinned: { at: string; by: ChatUser | null } | null
}

export type ChatChannel = {
  id: string
  workspaceId: string
  kind: "channel" | "direct"
  name: string | null
  description: string | null
  visibility: ChannelVisibility | null
  createdBy: string
  createdAt: string
  lastMessageAt: string | null
  // The seq of the newest message (0 when there are none).
  lastSeq: number
  memberCount: number
  // Messages pinned in it (at most CHAT_PINS_MAX).
  pinCount: number
  // Direct messages: the other person (yourself, for notes to self).
  otherUser: ChatUser | null
}

// A conversation the caller is in, with where they are in it.
export type ChatChannelSummary = ChatChannel & {
  lastReadSeq: number
  // Messages by others after lastReadSeq, and how many of them mention the caller.
  unread: number
  mentions: number
  // A message that is only files has an empty body; preview it by its first file's name.
  lastMessage: {
    authorId: string
    body: string
    createdAt: string
    attachmentCount: number
    firstAttachmentName: string | null
  } | null
}

// Server -> client events on the chat socket (/api/chat/ws). Every event about a conversation
// goes to its members only.
export type ChatServerEvent =
  | { type: "hello"; userId: string; online: string[] }
  | { type: "message.created"; workspaceId: string; message: ChatMessage }
  | { type: "message.updated"; workspaceId: string; message: ChatMessage }
  | { type: "message.deleted"; workspaceId: string; channelId: string; messageId: string }
  // The channel changed (name, description, visibility, members); refetch what shows it.
  | { type: "channel.updated"; workspaceId: string; channelId: string }
  // The channel is gone, or the recipient is no longer in it.
  | { type: "channel.removed"; workspaceId: string; channelId: string }
  // The recipient read up to seq, maybe in another tab.
  | { type: "read"; workspaceId: string; channelId: string; seq: number }
  | { type: "typing"; workspaceId: string; channelId: string; userId: string }
  | { type: "presence"; userId: string; online: boolean }
  | { type: "pong" }

// Client -> server events.
export type ChatClientEvent =
  | { type: "typing"; channelId: string }
  | { type: "ping" }
  // Sent on connect and whenever the tab gains or loses visibility and focus, or changes
  // workspace (ADR 0039): the workspace shown while attentive, else null.
  | { type: "attention"; workspaceId: string | null }

// The close code the server sends while it shuts down for a deploy (RFC 6455 "Service Restart");
// clients reconnect after it.
export const CHAT_RESTART_CLOSE_CODE = 1012
