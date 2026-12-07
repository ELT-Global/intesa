import type {
  ChannelVisibility,
  ChatChannel,
  ChatChannelSummary,
  ChatMessage,
} from "@intesa/api/schemas"
import { client, unwrap } from "../api"

export type {
  ChannelVisibility,
  ChatAttachment,
  ChatChannel,
  ChatChannelSummary,
  ChatEmbed,
  ChatMessage,
  ChatTaskRef,
  ChatUser,
} from "@intesa/api/schemas"

const workspaceChat = client.api.workspaces[":workspaceId"].chat
const channelApi = client.api.chat.channels[":channelId"]
const messageApi = client.api.chat.messages[":messageId"]
const attachmentApi = client.api.chat.attachments[":attachmentId"]

export type ChatConversations = { conversations: ChatChannelSummary[]; online: string[] }
export type BrowsableChannel = ChatChannel & { joined: boolean }
export type ChannelMember = {
  id: string
  name: string
  email: string
  avatarUrl: string | null
  joinedAt: string
}
export type ChannelDetail = {
  channel: ChatChannel
  members: ChannelMember[]
  joined: boolean
  canManage: boolean
}
/** A run of consecutive messages, oldest first, and whether more exist on either side. */
export type MessageWindow = { messages: ChatMessage[]; hasOlder: boolean; hasNewer: boolean }
export type ChatSearchResult = { message: ChatMessage; channel: ChatChannel }

type PageQuery = { before?: number; after?: number; around?: number; limit?: number }

// The query string only carries strings; the API coerces them back to numbers.
const pageQuery = (q: PageQuery) =>
  Object.fromEntries(
    Object.entries(q)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  )

export const chatApi = {
  conversations: (workspaceId: string): Promise<ChatConversations> =>
    unwrap(workspaceChat.$get({ param: { workspaceId } })),
  browse: async (workspaceId: string): Promise<BrowsableChannel[]> =>
    (await unwrap(workspaceChat.channels.$get({ param: { workspaceId } }))).channels,
  createChannel: async (
    workspaceId: string,
    json: {
      name: string
      description?: string
      visibility: ChannelVisibility
      memberIds?: string[]
    },
  ): Promise<ChatChannel> =>
    (await unwrap(workspaceChat.channels.$post({ param: { workspaceId }, json }))).channel,
  openDirect: async (workspaceId: string, userId: string): Promise<ChatChannel> =>
    (await unwrap(workspaceChat.direct.$post({ param: { workspaceId }, json: { userId } })))
      .channel,
  search: async (workspaceId: string, q: string): Promise<ChatSearchResult[]> =>
    (await unwrap(workspaceChat.search.$get({ param: { workspaceId }, query: { q } }))).results,

  channel: (channelId: string): Promise<ChannelDetail> =>
    unwrap(channelApi.$get({ param: { channelId } })),
  updateChannel: (
    channelId: string,
    json: { name?: string; description?: string | null; visibility?: ChannelVisibility },
  ) => unwrap(channelApi.$patch({ param: { channelId }, json })),
  deleteChannel: (channelId: string) => unwrap(channelApi.$delete({ param: { channelId } })),
  join: (channelId: string) => unwrap(channelApi.join.$post({ param: { channelId } })),
  leave: (channelId: string) => unwrap(channelApi.leave.$post({ param: { channelId } })),
  addMembers: (channelId: string, userIds: string[]) =>
    unwrap(channelApi.members.$post({ param: { channelId }, json: { userIds } })),
  removeMember: (channelId: string, userId: string) =>
    unwrap(channelApi.members[":userId"].$delete({ param: { channelId, userId } })),

  messages: (channelId: string, q: PageQuery = {}): Promise<MessageWindow> =>
    unwrap(channelApi.messages.$get({ param: { channelId }, query: pageQuery(q) })),
  send: async (
    channelId: string,
    body: string,
    clientId: string,
    attachmentIds: string[] = [],
  ): Promise<ChatMessage> =>
    (
      await unwrap(
        channelApi.messages.$post({
          param: { channelId },
          json: attachmentIds.length ? { body, clientId, attachmentIds } : { body, clientId },
        }),
      )
    ).message,
  markRead: (channelId: string, seq: number) =>
    unwrap(channelApi.read.$post({ param: { channelId }, json: { seq } })),
  editMessage: async (messageId: string, body: string): Promise<ChatMessage> =>
    (await unwrap(messageApi.$patch({ param: { messageId }, json: { body } }))).message,
  deleteMessage: (messageId: string) => unwrap(messageApi.$delete({ param: { messageId } })),

  /** Pinned messages, most recently pinned first. */
  pins: async (channelId: string): Promise<ChatMessage[]> =>
    (await unwrap(channelApi.pins.$get({ param: { channelId } }))).messages,
  pin: async (messageId: string): Promise<ChatMessage> =>
    (await unwrap(messageApi.pin.$put({ param: { messageId } }))).message,
  unpin: async (messageId: string): Promise<ChatMessage> =>
    (await unwrap(messageApi.pin.$delete({ param: { messageId } }))).message,
  /** A pending upload, or a file of a sent message (which goes too if nothing else is left). */
  deleteAttachment: (attachmentId: string) =>
    unwrap(attachmentApi.$delete({ param: { attachmentId } })),
}

export const chatKeys = {
  all: ["chat"] as const,
  conversations: (workspaceId: string) => ["chat", workspaceId, "conversations"] as const,
  browse: (workspaceId: string) => ["chat", workspaceId, "browse"] as const,
  search: (workspaceId: string, q: string) => ["chat", workspaceId, "search", q] as const,
  channel: (channelId: string) => ["chat", "channel", channelId] as const,
  messages: (channelId: string) => ["chat", "messages", channelId] as const,
  pins: (channelId: string) => ["chat", "pins", channelId] as const,
}
