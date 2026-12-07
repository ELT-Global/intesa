import { type Selectable, sql } from "kysely"
import { storeBlob } from "../artifacts/files"
import { DAY_MS, type Db, inTransaction, isUniqueViolation, newId, now } from "../db"
import type { ChatChannelTable } from "../db/schema"
import { ApiError } from "../lib/errors"
import { escapeLike } from "../tasks/relationships"
import { type Role, requireMembership } from "../workspaces/membership"
import type { ChatFile } from "./files"
import {
  CHAT_PINS_MAX,
  type ChannelVisibility,
  type ChatAttachment,
  type ChatChannel,
  type ChatChannelSummary,
  type ChatEmbed,
  type ChatMessage,
  type ChatTaskRef,
  type ChatUser,
} from "./schemas"
import { linkUrls, mentionedUserIds, taskKeys } from "./text"

export type ChannelRow = Selectable<ChatChannelTable>

export type ChannelAccess = {
  channel: ChannelRow
  // The caller's role in the channel's workspace.
  role: Role
  // Whether the caller is in the channel. Only public channels are visible without it.
  joined: boolean
}

const directKey = (workspaceId: string, a: string, b: string) =>
  `${workspaceId}:${[a, b].sort().join(":")}`

// The two user ids of a direct conversation (the same id twice for notes to self).
const directUserIds = (channel: Pick<ChannelRow, "directKey">): [string, string] => {
  const [, a = "", b = ""] = (channel.directKey ?? "").split(":")
  return [a, b]
}

// Resolves the caller's access to a channel. NOT_FOUND unless they are in its workspace and the
// channel is public or they are in it, so private channels cannot be probed.
export async function requireChannel(
  db: Db,
  userId: string,
  channelId: string,
): Promise<ChannelAccess> {
  const channel = await db
    .selectFrom("chatChannels")
    .selectAll()
    .where("id", "=", channelId)
    .executeTakeFirst()
  if (!channel) throw new ApiError("NOT_FOUND", "Conversation not found")
  const role = await requireMembership(db, userId, channel.workspaceId).catch(() => {
    throw new ApiError("NOT_FOUND", "Conversation not found")
  })
  const joined = Boolean(
    await db
      .selectFrom("chatMembers")
      .select("userId")
      .where("channelId", "=", channelId)
      .where("userId", "=", userId)
      .executeTakeFirst(),
  )
  if (!joined && channel.visibility !== "public") {
    throw new ApiError("NOT_FOUND", "Conversation not found")
  }
  return { channel, role, joined }
}

export async function requireJoined(db: Db, userId: string, channelId: string) {
  const access = await requireChannel(db, userId, channelId)
  if (!access.joined) throw new ApiError("FORBIDDEN", "Join the channel first")
  return access
}

// The channel's creator and workspace owners manage a channel: rename it, change who can see
// it, remove people and delete it.
export function canManage({ channel, role }: ChannelAccess, userId: string) {
  return channel.kind === "channel" && (channel.createdBy === userId || role === "owner")
}

export function assertCanManage(access: ChannelAccess, userId: string) {
  if (!canManage(access, userId)) {
    throw new ApiError("FORBIDDEN", "Only the channel's creator or a workspace owner can do this")
  }
}

export async function channelMemberIds(db: Db, channelId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("chatMembers")
    .select("userId")
    .where("channelId", "=", channelId)
    .execute()
  return rows.map((r) => r.userId)
}

// Everyone who shares a workspace with the user, the user included.
export async function coMemberIds(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("workspaceMembers as other")
    .innerJoin("workspaceMembers as mine", "mine.workspaceId", "other.workspaceId")
    .select("other.userId")
    .distinct()
    .where("mine.userId", "=", userId)
    .execute()
  return rows.map((r) => r.userId)
}

async function workspaceUserIds(db: Db, workspaceId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await db
    .selectFrom("workspaceMembers")
    .select("userId")
    .where("workspaceId", "=", workspaceId)
    .where("userId", "in", ids)
    .execute()
  return rows.map((r) => r.userId)
}

async function chatUsers(db: Db, ids: string[]): Promise<Map<string, ChatUser>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom("users")
    .select(["id", "name", "avatarUrl"])
    .where("id", "in", [...new Set(ids)])
    .execute()
  return new Map(rows.map((u) => [u.id, u]))
}

async function toChannels(db: Db, userId: string, rows: ChannelRow[]): Promise<ChatChannel[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const counts = await db
    .selectFrom("chatMembers")
    .select(["channelId", (eb) => eb.fn.countAll().as("n")])
    .where("channelId", "in", ids)
    .groupBy("channelId")
    .execute()
  const memberCount = new Map(counts.map((r) => [r.channelId, Number(r.n)]))
  const pins = await db
    .selectFrom("chatMessages")
    .select(["channelId", (eb) => eb.fn.countAll().as("n")])
    .where("channelId", "in", ids)
    .where("pinnedAt", "is not", null)
    .groupBy("channelId")
    .execute()
  const pinCount = new Map(pins.map((r) => [r.channelId, Number(r.n)]))
  const others = rows
    .filter((r) => r.kind === "direct")
    .map((r) => {
      const [a, b] = directUserIds(r)
      return a === userId ? b : a
    })
  const users = await chatUsers(db, others)
  return rows.map((r) => {
    const [a, b] = directUserIds(r)
    return {
      id: r.id,
      workspaceId: r.workspaceId,
      kind: r.kind,
      name: r.name,
      description: r.description,
      visibility: r.visibility,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      lastMessageAt: r.lastMessageAt,
      lastSeq: Number(r.messageCounter),
      memberCount: memberCount.get(r.id) ?? 0,
      pinCount: pinCount.get(r.id) ?? 0,
      otherUser: r.kind === "direct" ? (users.get(a === userId ? b : a) ?? null) : null,
    }
  })
}

export async function loadChannel(db: Db, userId: string, channelId: string) {
  const row = await db
    .selectFrom("chatChannels")
    .selectAll()
    .where("id", "=", channelId)
    .executeTakeFirstOrThrow()
  const [channel] = await toChannels(db, userId, [row])
  return channel as ChatChannel
}

export async function channelMembers(db: Db, channelId: string) {
  return db
    .selectFrom("chatMembers")
    .innerJoin("users", "users.id", "chatMembers.userId")
    .select(["users.id", "users.name", "users.email", "users.avatarUrl", "chatMembers.joinedAt"])
    .where("chatMembers.channelId", "=", channelId)
    .orderBy("users.name")
    .execute()
}

// The caller's conversations in a workspace, with unread counts and the newest message.
export async function listConversations(
  db: Db,
  userId: string,
  workspaceId: string,
): Promise<ChatChannelSummary[]> {
  const rows = await db
    .selectFrom("chatMembers as m")
    .innerJoin("chatChannels as c", "c.id", "m.channelId")
    .selectAll("c")
    .select("m.lastReadSeq")
    .select((eb) => [
      eb
        .selectFrom("chatMessages as msg")
        .select(eb.fn.countAll().as("n"))
        .whereRef("msg.channelId", "=", "c.id")
        .whereRef("msg.seq", ">", "m.lastReadSeq")
        .where("msg.authorId", "!=", userId)
        .as("unread"),
      eb
        .selectFrom("chatMentions as men")
        .innerJoin("chatMessages as mm", "mm.id", "men.messageId")
        .select(eb.fn.countAll().as("n"))
        .where("men.userId", "=", userId)
        .whereRef("mm.channelId", "=", "c.id")
        .whereRef("mm.seq", ">", "m.lastReadSeq")
        .where("mm.authorId", "!=", userId)
        .as("mentions"),
    ])
    .where("m.userId", "=", userId)
    .where("c.workspaceId", "=", workspaceId)
    .execute()
  const channels = await toChannels(db, userId, rows)
  const ids = rows.map((r) => r.id)
  const last =
    ids.length === 0
      ? []
      : await db
          .selectFrom("chatMessages as msg")
          .select(["msg.id", "msg.channelId", "msg.authorId", "msg.body", "msg.createdAt"])
          .where("msg.channelId", "in", ids)
          .where((eb) =>
            eb(
              "msg.seq",
              "=",
              eb
                .selectFrom("chatMessages as newest")
                .select((e) => e.fn.max("newest.seq").as("seq"))
                .whereRef("newest.channelId", "=", "msg.channelId"),
            ),
          )
          .execute()
  const lastBy = new Map(last.map((m) => [m.channelId, m]))
  const files = await attachmentsOf(
    db,
    last.map((m) => m.id),
  )
  return channels.map((channel, i) => {
    const row = rows[i] as (typeof rows)[number]
    const m = lastBy.get(channel.id)
    return {
      ...channel,
      lastReadSeq: Number(row.lastReadSeq),
      unread: Number(row.unread ?? 0),
      mentions: Number(row.mentions ?? 0),
      lastMessage: m
        ? {
            authorId: m.authorId,
            body: m.body.slice(0, 200),
            createdAt: m.createdAt,
            attachmentCount: files.get(m.id)?.length ?? 0,
            firstAttachmentName: files.get(m.id)?.[0]?.name ?? null,
          }
        : null,
    }
  })
}

// Public channels of the workspace and the private ones the caller is in.
export async function browseChannels(db: Db, userId: string, workspaceId: string) {
  const rows = await db
    .selectFrom("chatChannels as c")
    .selectAll("c")
    .where("c.workspaceId", "=", workspaceId)
    .where("c.kind", "=", "channel")
    .where((eb) =>
      eb.or([
        eb("c.visibility", "=", "public"),
        eb.exists(
          eb
            .selectFrom("chatMembers")
            .select("userId")
            .whereRef("chatMembers.channelId", "=", "c.id")
            .where("chatMembers.userId", "=", userId),
        ),
      ]),
    )
    .orderBy("c.name")
    .execute()
  const mine = new Set(
    (
      await db
        .selectFrom("chatMembers")
        .select("channelId")
        .where("userId", "=", userId)
        .where("channelId", "in", rows.length ? rows.map((r) => r.id) : [""])
        .execute()
    ).map((r) => r.channelId),
  )
  return (await toChannels(db, userId, rows)).map((c) => ({ ...c, joined: mine.has(c.id) }))
}

export async function createChannel(
  db: Db,
  userId: string,
  workspaceId: string,
  input: {
    name: string
    description?: string
    visibility: ChannelVisibility
    memberIds?: string[]
  },
): Promise<string> {
  const id = newId()
  const at = now()
  const others = await workspaceUserIds(
    db,
    workspaceId,
    (input.memberIds ?? []).filter((m) => m !== userId),
  )
  try {
    await inTransaction(db, async (trx) => {
      await trx
        .insertInto("chatChannels")
        .values({
          id,
          workspaceId,
          kind: "channel",
          name: input.name,
          description: input.description || null,
          visibility: input.visibility,
          directKey: null,
          createdBy: userId,
          createdAt: at,
          updatedAt: at,
          lastMessageAt: null,
        })
        .execute()
      await trx
        .insertInto("chatMembers")
        .values([userId, ...others].map((u) => ({ channelId: id, userId: u, joinedAt: at })))
        .execute()
    })
  } catch (err) {
    if (isUniqueViolation(err)) throw new ApiError("CONFLICT", `#${input.name} already exists`)
    throw err
  }
  return id
}

// The direct conversation between the caller and another member, made on first use.
export async function openDirect(
  db: Db,
  userId: string,
  workspaceId: string,
  otherId: string,
): Promise<{ id: string; created: boolean }> {
  if ((await workspaceUserIds(db, workspaceId, [otherId])).length === 0) {
    throw new ApiError("NOT_FOUND", "Member not found")
  }
  const key = directKey(workspaceId, userId, otherId)
  const find = () =>
    db.selectFrom("chatChannels").select("id").where("directKey", "=", key).executeTakeFirst()
  const existing = await find()
  if (existing) return { id: existing.id, created: false }
  const id = newId()
  const at = now()
  try {
    await inTransaction(db, async (trx) => {
      await trx
        .insertInto("chatChannels")
        .values({
          id,
          workspaceId,
          kind: "direct",
          name: null,
          description: null,
          visibility: null,
          directKey: key,
          createdBy: userId,
          createdAt: at,
          updatedAt: at,
          lastMessageAt: null,
        })
        .execute()
      await trx
        .insertInto("chatMembers")
        .values(
          [...new Set([userId, otherId])].map((u) => ({ channelId: id, userId: u, joinedAt: at })),
        )
        .execute()
    })
  } catch (err) {
    // Both people opened it at once; the other request made it.
    if (isUniqueViolation(err)) {
      const made = await find()
      if (made) return { id: made.id, created: false }
    }
    throw err
  }
  return { id, created: true }
}

export async function updateChannel(
  db: Db,
  channelId: string,
  patch: { name?: string; description?: string | null; visibility?: ChannelVisibility },
) {
  try {
    await db
      .updateTable("chatChannels")
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description || null }),
        ...(patch.visibility !== undefined && { visibility: patch.visibility }),
        updatedAt: now(),
      })
      .where("id", "=", channelId)
      .execute()
  } catch (err) {
    if (isUniqueViolation(err)) throw new ApiError("CONFLICT", `#${patch.name} already exists`)
    throw err
  }
}

// Adds workspace members to a channel; returns the ones who were not in it yet.
export async function addChannelMembers(
  db: Db,
  channel: ChannelRow,
  userIds: string[],
): Promise<string[]> {
  const eligible = await workspaceUserIds(db, channel.workspaceId, [...new Set(userIds)])
  if (eligible.length < new Set(userIds).size) {
    throw new ApiError("VALIDATION_ERROR", "Only members of the workspace can join its channels")
  }
  const present = new Set(await channelMemberIds(db, channel.id))
  const added = eligible.filter((u) => !present.has(u))
  if (added.length === 0) return []
  const at = now()
  await db
    .insertInto("chatMembers")
    .values(added.map((u) => ({ channelId: channel.id, userId: u, joinedAt: at })))
    .onConflict((oc) => oc.columns(["channelId", "userId"]).doNothing())
    .execute()
  return added
}

// Takes someone out of a channel. A private channel nobody is left in is deleted, since no one
// could ever open it again. Returns whether the channel was deleted.
export async function removeChannelMember(db: Db, channel: ChannelRow, userId: string) {
  return inTransaction(db, async (trx) => {
    await trx
      .deleteFrom("chatMembers")
      .where("channelId", "=", channel.id)
      .where("userId", "=", userId)
      .execute()
    if (channel.visibility !== "private") return false
    const left = await trx
      .selectFrom("chatMembers")
      .select("userId")
      .where("channelId", "=", channel.id)
      .executeTakeFirst()
    if (left) return false
    await trx.deleteFrom("chatChannels").where("id", "=", channel.id).execute()
    return true
  })
}

// When someone leaves a workspace they leave its channels too. Their direct conversations stay
// so the other person keeps the history.
export async function leaveWorkspaceChannels(db: Db, workspaceId: string, userId: string) {
  await db
    .deleteFrom("chatMembers")
    .where("userId", "=", userId)
    .where(
      "channelId",
      "in",
      db
        .selectFrom("chatChannels")
        .select("id")
        .where("workspaceId", "=", workspaceId)
        .where("kind", "=", "channel"),
    )
    .execute()
  // Private channels they were the last one in.
  await db
    .deleteFrom("chatChannels")
    .where("workspaceId", "=", workspaceId)
    .where("visibility", "=", "private")
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("chatMembers")
            .select("userId")
            .whereRef("chatMembers.channelId", "=", "chatChannels.id"),
        ),
      ),
    )
    .execute()
}

// In a direct conversation both people must still be in the workspace to write.
export async function assertCanPost(db: Db, channel: ChannelRow) {
  if (channel.kind !== "direct") return
  const ids = [...new Set(directUserIds(channel))]
  if ((await workspaceUserIds(db, channel.workspaceId, ids)).length < ids.length) {
    throw new ApiError("FORBIDDEN", "They are no longer in this workspace")
  }
}

type MessageRow = {
  id: string
  channelId: string
  seq: number
  body: string
  clientId: string | null
  createdAt: string
  editedAt: string | null
  authorId: string
  authorName: string
  authorAvatarUrl: string | null
  pinnedAt: string | null
  pinnedBy: string | null
  pinnerName: string | null
  pinnerAvatarUrl: string | null
}

const messageQuery = (db: Db) =>
  db
    .selectFrom("chatMessages as msg")
    .innerJoin("users as author", "author.id", "msg.authorId")
    .leftJoin("users as pinner", "pinner.id", "msg.pinnedBy")
    .select([
      "msg.id",
      "msg.channelId",
      "msg.seq",
      "msg.body",
      "msg.clientId",
      "msg.createdAt",
      "msg.editedAt",
      "msg.authorId",
      "author.name as authorName",
      "author.avatarUrl as authorAvatarUrl",
      "msg.pinnedAt",
      "msg.pinnedBy",
      "pinner.name as pinnerName",
      "pinner.avatarUrl as pinnerAvatarUrl",
    ])

export const attachmentUrl = (id: string) => `/api/chat/attachments/${id}`

const toAttachment = (a: {
  id: string
  name: string
  mimeType: string
  size: number
}): ChatAttachment => ({
  id: a.id,
  name: a.name,
  mimeType: a.mimeType,
  size: Number(a.size),
  url: attachmentUrl(a.id),
})

// The attachments of messages, each list in upload order.
async function attachmentsOf(db: Db, messageIds: string[]) {
  const map = new Map<string, ChatAttachment[]>()
  if (messageIds.length === 0) return map
  const rows = await db
    .selectFrom("chatAttachments")
    .select(["id", "messageId", "name", "mimeType", "size"])
    .where("messageId", "in", messageIds)
    .orderBy("createdAt")
    .orderBy("id")
    .execute()
  for (const row of rows) {
    const key = row.messageId as string
    map.set(key, [...(map.get(key) ?? []), toAttachment(row)])
  }
  return map
}

async function hydrate(db: Db, rows: MessageRow[]): Promise<ChatMessage[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const [mentions, tasks, links, files] = await Promise.all([
    db
      .selectFrom("chatMentions")
      .select(["messageId", "userId"])
      .where("messageId", "in", ids)
      .execute(),
    db
      .selectFrom("chatMessageTasks as mt")
      .innerJoin("tasks", "tasks.id", "mt.taskId")
      .innerJoin("projects", "projects.id", "tasks.projectId")
      .select([
        "mt.messageId",
        "tasks.id",
        "tasks.number",
        "tasks.title",
        "tasks.status",
        "tasks.projectId",
        "projects.key",
      ])
      .where("mt.messageId", "in", ids)
      .execute(),
    db
      .selectFrom("chatMessageLinks as l")
      .innerJoin("chatLinkPreviews as p", "p.url", "l.url")
      .select([
        "l.messageId",
        "l.position",
        "p.url",
        "p.kind",
        "p.title",
        "p.description",
        "p.imageUrl",
        "p.siteName",
      ])
      .where("l.messageId", "in", ids)
      .where("p.status", "=", "ok")
      .orderBy("l.position")
      .execute(),
    attachmentsOf(db, ids),
  ])
  const group = <T extends { messageId: string }>(items: T[]) => {
    const map = new Map<string, T[]>()
    for (const item of items) map.set(item.messageId, [...(map.get(item.messageId) ?? []), item])
    return map
  }
  const mentionsBy = group(mentions)
  const tasksBy = group(tasks)
  const linksBy = group(links)
  return rows.map((r) => ({
    id: r.id,
    channelId: r.channelId,
    seq: Number(r.seq),
    body: r.body,
    clientId: r.clientId,
    author: { id: r.authorId, name: r.authorName, avatarUrl: r.authorAvatarUrl },
    createdAt: r.createdAt,
    editedAt: r.editedAt,
    mentions: (mentionsBy.get(r.id) ?? []).map((m) => m.userId),
    tasks: (tasksBy.get(r.id) ?? []).map(
      (t): ChatTaskRef => ({
        id: t.id,
        key: `${t.key}-${t.number}`,
        title: t.title,
        status: t.status,
        projectId: t.projectId,
      }),
    ),
    embeds: (linksBy.get(r.id) ?? []).map(
      (l): ChatEmbed => ({
        url: l.url,
        kind: l.kind ?? "page",
        title: l.title,
        description: l.description,
        imageUrl: l.imageUrl,
        siteName: l.siteName,
      }),
    ),
    attachments: files.get(r.id) ?? [],
    pinned: r.pinnedAt
      ? {
          at: r.pinnedAt,
          by:
            r.pinnedBy && r.pinnerName
              ? { id: r.pinnedBy, name: r.pinnerName, avatarUrl: r.pinnerAvatarUrl }
              : null,
        }
      : null,
  }))
}

export async function loadMessage(db: Db, messageId: string): Promise<ChatMessage | undefined> {
  const [message] = await hydrate(
    db,
    await messageQuery(db).where("msg.id", "=", messageId).execute(),
  )
  return message
}

export async function listMessages(
  db: Db,
  channelId: string,
  q: { before?: number; after?: number; around?: number; limit: number },
) {
  const base = () => messageQuery(db).where("msg.channelId", "=", channelId)
  const older = (below: number | undefined, limit: number, inclusive = false) => {
    let query = base()
    if (below !== undefined) query = query.where("msg.seq", inclusive ? "<=" : "<", below)
    return query
      .orderBy("msg.seq", "desc")
      .limit(limit + 1)
      .execute()
  }
  const newer = (above: number, limit: number) =>
    base()
      .where("msg.seq", ">", above)
      .orderBy("msg.seq", "asc")
      .limit(limit + 1)
      .execute()

  let before: MessageRow[] = []
  let after: MessageRow[] = []
  let hasOlder = false
  let hasNewer = false
  if (q.after !== undefined) {
    after = await newer(q.after, q.limit)
    hasNewer = after.length > q.limit
    after = after.slice(0, q.limit)
    hasOlder = true
  } else if (q.around !== undefined) {
    const half = Math.max(1, Math.floor(q.limit / 2))
    before = await older(q.around, half, true)
    after = await newer(q.around, q.limit - half)
    hasOlder = before.length > half
    hasNewer = after.length > q.limit - half
    before = before.slice(0, half)
    after = after.slice(0, q.limit - half)
  } else {
    before = await older(q.before, q.limit)
    hasOlder = before.length > q.limit
    before = before.slice(0, q.limit)
    hasNewer = q.before !== undefined
  }
  const rows = [...before.reverse(), ...after]
  return { messages: await hydrate(db, rows), hasOlder, hasNewer }
}

// Writes what a body refers to: mentions of workspace members, tasks named by key, and links.
// Returns the links, whose previews are fetched afterwards.
async function writeRefs(trx: Db, workspaceId: string, messageId: string, body: string) {
  await trx.deleteFrom("chatMentions").where("messageId", "=", messageId).execute()
  await trx.deleteFrom("chatMessageTasks").where("messageId", "=", messageId).execute()
  await trx.deleteFrom("chatMessageLinks").where("messageId", "=", messageId).execute()

  const mentioned = await workspaceUserIds(trx, workspaceId, mentionedUserIds(body).slice(0, 50))
  if (mentioned.length) {
    await trx
      .insertInto("chatMentions")
      .values(mentioned.map((userId) => ({ messageId, userId })))
      .execute()
  }

  const keys = taskKeys(body).slice(0, 20)
  if (keys.length) {
    const tasks = await trx
      .selectFrom("tasks")
      .innerJoin("projects", "projects.id", "tasks.projectId")
      .select("tasks.id")
      .where("projects.workspaceId", "=", workspaceId)
      .where((eb) =>
        eb.or(
          keys.map((k) =>
            eb.and([eb("projects.key", "=", k.projectKey), eb("tasks.number", "=", k.number)]),
          ),
        ),
      )
      .execute()
    if (tasks.length) {
      await trx
        .insertInto("chatMessageTasks")
        .values(tasks.map((t) => ({ messageId, taskId: t.id })))
        .execute()
    }
  }

  const urls = linkUrls(body)
  if (urls.length) {
    await trx
      .insertInto("chatMessageLinks")
      .values(urls.map((url, position) => ({ messageId, url, position })))
      .execute()
  }
  return urls
}

export async function sendMessage(
  db: Db,
  channel: ChannelRow,
  userId: string,
  input: { body: string; clientId?: string; attachmentIds?: string[] },
): Promise<{ message: ChatMessage; created: boolean; urls: string[] }> {
  const byClientId = async () => {
    if (!input.clientId) return undefined
    const row = await db
      .selectFrom("chatMessages")
      .select("id")
      .where("channelId", "=", channel.id)
      .where("authorId", "=", userId)
      .where("clientId", "=", input.clientId)
      .executeTakeFirst()
    return row && (await loadMessage(db, row.id))
  }
  // A replay returns the first message, whose attachments are no longer pending.
  const sent = await byClientId()
  if (sent) return { message: sent, created: false, urls: [] }

  // A message of only files has an empty body.
  const body = input.body.trim() ? input.body : ""
  const attachmentIds = [...new Set(input.attachmentIds ?? [])]
  if (!body && attachmentIds.length === 0) {
    throw new ApiError("VALIDATION_ERROR", "Write a message")
  }
  const id = newId()
  let urls: string[] = []
  try {
    await inTransaction(db, async (trx) => {
      const at = now()
      // The increment and the insert share a transaction, so seqs are gap-free and unique.
      const { messageCounter: seq } = await trx
        .updateTable("chatChannels")
        .set((eb) => ({ messageCounter: eb("messageCounter", "+", 1), lastMessageAt: at }))
        .where("id", "=", channel.id)
        .returning("messageCounter")
        .executeTakeFirstOrThrow()
      await trx
        .insertInto("chatMessages")
        .values({
          id,
          channelId: channel.id,
          seq,
          authorId: userId,
          body,
          clientId: input.clientId ?? null,
          createdAt: at,
          editedAt: null,
          pinnedAt: null,
          pinnedBy: null,
        })
        .execute()
      await attachTo(trx, channel.id, userId, id, attachmentIds)
      urls = await writeRefs(trx, channel.workspaceId, id, body)
      // Writing a message means you have read up to it.
      await trx
        .updateTable("chatMembers")
        .set({ lastReadSeq: seq })
        .where("channelId", "=", channel.id)
        .where("userId", "=", userId)
        .where("lastReadSeq", "<", seq)
        .execute()
    })
  } catch (err) {
    // The same send raced itself (a retry while the first was in flight).
    if (isUniqueViolation(err)) {
      const first = await byClientId()
      if (first) return { message: first, created: false, urls: [] }
    }
    throw err
  }
  return { message: (await loadMessage(db, id)) as ChatMessage, created: true, urls }
}

// Links the sender's pending uploads to their new message. Each must be theirs, in this
// conversation and not sent yet, or nothing is sent.
async function attachTo(
  trx: Db,
  channelId: string,
  userId: string,
  messageId: string,
  attachmentIds: string[],
) {
  if (attachmentIds.length === 0) return
  // Guarded by `message_id is null`, so of two sends racing for one file only one links it.
  const { numUpdatedRows } = await trx
    .updateTable("chatAttachments")
    .set({ messageId })
    .where("id", "in", attachmentIds)
    .where("channelId", "=", channelId)
    .where("uploaderId", "=", userId)
    .where("messageId", "is", null)
    .executeTakeFirst()
  if (Number(numUpdatedRows) !== attachmentIds.length) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "Attach only files you uploaded to this conversation and have not sent yet",
    )
  }
}

export async function requireMessage(db: Db, userId: string, messageId: string) {
  const row = await db
    .selectFrom("chatMessages")
    .select(["id", "channelId", "authorId", "body", "pinnedAt"])
    .where("id", "=", messageId)
    .executeTakeFirst()
  if (!row) throw new ApiError("NOT_FOUND", "Message not found")
  const access = await requireChannel(db, userId, row.channelId).catch(() => {
    throw new ApiError("NOT_FOUND", "Message not found")
  })
  return { ...access, message: row }
}

export async function editMessage(db: Db, workspaceId: string, messageId: string, body: string) {
  return inTransaction(db, async (trx) => {
    await trx
      .updateTable("chatMessages")
      .set({ body, editedAt: now() })
      .where("id", "=", messageId)
      .execute()
    return writeRefs(trx, workspaceId, messageId, body)
  })
}

export async function searchMessages(
  db: Db,
  userId: string,
  workspaceId: string,
  q: string,
  channelId?: string,
) {
  const term = `%${escapeLike(q.toLowerCase())}%`
  let query = messageQuery(db)
    .innerJoin("chatChannels as c", "c.id", "msg.channelId")
    .where("c.workspaceId", "=", workspaceId)
    .where((eb) =>
      eb.or([
        eb("c.visibility", "=", "public"),
        eb.exists(
          eb
            .selectFrom("chatMembers")
            .select("userId")
            .whereRef("chatMembers.channelId", "=", "c.id")
            .where("chatMembers.userId", "=", userId),
        ),
      ]),
    )
    .where((eb) =>
      eb.or([
        sql<boolean>`lower(msg.body) like ${term} escape '\\'`,
        // Or one of its files is named so.
        eb.exists(
          eb
            .selectFrom("chatAttachments as a")
            .select("a.id")
            .whereRef("a.messageId", "=", "msg.id")
            .where(sql<boolean>`lower(a.name) like ${term} escape '\\'`),
        ),
      ]),
    )
  if (channelId) query = query.where("msg.channelId", "=", channelId)
  const rows = await query.orderBy("msg.createdAt", "desc").limit(50).execute()
  const messages = await hydrate(db, rows)
  const channelRows = rows.length
    ? await db
        .selectFrom("chatChannels")
        .selectAll()
        .where("id", "in", [...new Set(rows.map((r) => r.channelId))])
        .execute()
    : []
  const channels = new Map((await toChannels(db, userId, channelRows)).map((c) => [c.id, c]))
  return messages.map((message) => ({
    message,
    channel: channels.get(message.channelId) as ChatChannel,
  }))
}

// Pins or unpins a message. Pinning a pinned message keeps who pinned it and when. Returns
// whether anything changed.
export async function setPinned(
  db: Db,
  message: { id: string; channelId: string },
  userId: string,
  pinned: boolean,
): Promise<boolean> {
  return inTransaction(db, async (trx) => {
    if (!pinned) {
      const result = await trx
        .updateTable("chatMessages")
        .set({ pinnedAt: null, pinnedBy: null })
        .where("id", "=", message.id)
        .where("pinnedAt", "is not", null)
        .executeTakeFirst()
      return Number(result.numUpdatedRows) > 0
    }
    const { n } = await trx
      .selectFrom("chatMessages")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("channelId", "=", message.channelId)
      .where("pinnedAt", "is not", null)
      .executeTakeFirstOrThrow()
    const result = await trx
      .updateTable("chatMessages")
      .set({ pinnedAt: now(), pinnedBy: userId })
      .where("id", "=", message.id)
      .where("pinnedAt", "is", null)
      .executeTakeFirst()
    const changed = Number(result.numUpdatedRows) > 0
    if (changed && Number(n) >= CHAT_PINS_MAX) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `A conversation can have at most ${CHAT_PINS_MAX} pinned messages. Unpin one first.`,
      )
    }
    return changed
  })
}

// Pinned messages of a conversation, most recently pinned first.
export async function listPins(db: Db, channelId: string) {
  const rows = await messageQuery(db)
    .where("msg.channelId", "=", channelId)
    .where("msg.pinnedAt", "is not", null)
    .orderBy("msg.pinnedAt", "desc")
    .orderBy("msg.seq", "desc")
    .limit(CHAT_PINS_MAX)
    .execute()
  return hydrate(db, rows)
}

// Stores an upload for a message the uploader has yet to send.
export async function createAttachment(
  db: Db,
  channelId: string,
  uploaderId: string,
  file: ChatFile,
): Promise<ChatAttachment> {
  const id = newId()
  await inTransaction(db, async (trx) => {
    await trx
      .insertInto("chatAttachments")
      .values({
        id,
        channelId,
        messageId: null,
        uploaderId,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        blobHash: await storeBlob(trx, file),
        createdAt: now(),
      })
      .execute()
  })
  return toAttachment({ id, ...file })
}

// Resolves an attachment the caller may see: one in a conversation they can read, and while it
// is pending, only their own. NOT_FOUND otherwise, so ids cannot be probed.
export async function requireAttachment(db: Db, userId: string, attachmentId: string) {
  const attachment = await db
    .selectFrom("chatAttachments")
    .select(["id", "channelId", "messageId", "uploaderId", "name", "mimeType", "size"])
    .where("id", "=", attachmentId)
    .executeTakeFirst()
  if (!attachment || (attachment.messageId === null && attachment.uploaderId !== userId)) {
    throw new ApiError("NOT_FOUND", "File not found")
  }
  const access = await requireChannel(db, userId, attachment.channelId).catch(() => {
    throw new ApiError("NOT_FOUND", "File not found")
  })
  return { ...access, attachment }
}

export async function attachmentContent(db: Db, attachmentId: string) {
  return db
    .selectFrom("chatAttachments")
    .innerJoin("blobs", "blobs.hash", "chatAttachments.blobHash")
    .select([
      "chatAttachments.name",
      "chatAttachments.mimeType",
      "chatAttachments.size",
      "blobs.content",
    ])
    .where("chatAttachments.id", "=", attachmentId)
    .executeTakeFirst()
}

// Removes an attachment. A sent message left with no text and no files goes with it. Returns
// what happened to its message, if it had one.
export async function deleteAttachment(
  db: Db,
  attachment: { id: string; messageId: string | null },
): Promise<"none" | "updated" | "deleted"> {
  return inTransaction(db, async (trx) => {
    await trx.deleteFrom("chatAttachments").where("id", "=", attachment.id).execute()
    if (!attachment.messageId) return "none"
    const message = await trx
      .selectFrom("chatMessages")
      .select("body")
      .where("id", "=", attachment.messageId)
      .executeTakeFirst()
    if (!message) return "none"
    const left = await trx
      .selectFrom("chatAttachments")
      .select("id")
      .where("messageId", "=", attachment.messageId)
      .executeTakeFirst()
    if (left || message.body.trim()) return "updated"
    await trx.deleteFrom("chatMessages").where("id", "=", attachment.messageId).execute()
    return "deleted"
  })
}

// Uploads never sent are deleted after a day (the triggers release their bytes). Returns how
// many went.
export async function sweepPendingAttachments(db: Db, at = new Date()): Promise<number> {
  // Returned rather than counted from the delete: some SQLite drivers count the blobs the
  // triggers delete as well.
  const swept = await db
    .deleteFrom("chatAttachments")
    .where("messageId", "is", null)
    .where("createdAt", "<", new Date(at.getTime() - DAY_MS).toISOString())
    .returning("id")
    .execute()
  return swept.length
}
