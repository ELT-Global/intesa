import type { Server } from "bun"
import { Hono } from "hono"
import { type AppEnv, requireUser } from "../auth/middleware"
import { attachmentResponse, chatUploadLimit, readChatFile } from "../chat/files"
import {
  addChannelMembersBody,
  attachmentQuery,
  CHAT_PENDING_ATTACHMENTS_MAX,
  chatSearchQuery,
  createChannelBody,
  directBody,
  editMessageBody,
  listMessagesQuery,
  markReadBody,
  patchChannelBody,
  sendMessageBody,
} from "../chat/schemas"
import {
  addChannelMembers,
  assertCanManage,
  assertCanPost,
  attachmentContent,
  browseChannels,
  canManage,
  channelMemberIds,
  channelMembers,
  createAttachment,
  createChannel,
  deleteAttachment,
  editMessage,
  listConversations,
  listMessages,
  listPins,
  loadChannel,
  loadMessage,
  openDirect,
  removeChannelMember,
  requireAttachment,
  requireChannel,
  requireJoined,
  requireMessage,
  searchMessages,
  sendMessage,
  setPinned,
  updateChannel,
} from "../chat/service"
import type { ChatSocketData } from "../chat/socket"
import type { Deps } from "../deps"
import { ApiError } from "../lib/errors"
import { validate } from "../lib/validate"
import { chatMessageNotification } from "../push/notifications"
import { requireMembership } from "../workspaces/membership"

export function workspaceChatRoutes({ db, chat }: Deps) {
  return (
    new Hono<AppEnv>()
      .use(requireUser(db))
      // The caller's conversations with unread counts, and who in the workspace is online.
      .get("/:workspaceId/chat", async (c) => {
        const workspaceId = c.req.param("workspaceId")
        await requireMembership(db, c.var.user.id, workspaceId)
        await chat.reads.flush()
        const conversations = await listConversations(db, c.var.user.id, workspaceId)
        const members = await db
          .selectFrom("workspaceMembers")
          .select("userId")
          .where("workspaceId", "=", workspaceId)
          .execute()
        return c.json({
          conversations,
          online: chat.hub.onlineAmong(members.map((m) => m.userId)),
        })
      })
      .get("/:workspaceId/chat/channels", async (c) => {
        const workspaceId = c.req.param("workspaceId")
        await requireMembership(db, c.var.user.id, workspaceId)
        return c.json({ channels: await browseChannels(db, c.var.user.id, workspaceId) })
      })
      .post("/:workspaceId/chat/channels", validate("json", createChannelBody), async (c) => {
        const workspaceId = c.req.param("workspaceId")
        await requireMembership(db, c.var.user.id, workspaceId)
        const id = await createChannel(db, c.var.user.id, workspaceId, c.req.valid("json"))
        chat.hub.send(await channelMemberIds(db, id), {
          type: "channel.updated",
          workspaceId,
          channelId: id,
        })
        return c.json({ channel: await loadChannel(db, c.var.user.id, id) }, 201)
      })
      // The direct conversation with a member, made on first use.
      .post("/:workspaceId/chat/direct", validate("json", directBody), async (c) => {
        const workspaceId = c.req.param("workspaceId")
        await requireMembership(db, c.var.user.id, workspaceId)
        const { id, created } = await openDirect(
          db,
          c.var.user.id,
          workspaceId,
          c.req.valid("json").userId,
        )
        return c.json({ channel: await loadChannel(db, c.var.user.id, id) }, created ? 201 : 200)
      })
      .get("/:workspaceId/chat/search", validate("query", chatSearchQuery), async (c) => {
        const workspaceId = c.req.param("workspaceId")
        await requireMembership(db, c.var.user.id, workspaceId)
        const { q, channelId } = c.req.valid("query")
        return c.json({
          results: await searchMessages(db, c.var.user.id, workspaceId, q, channelId),
        })
      })
  )
}

export function chatRoutes({ db, config, chat, push }: Deps) {
  const channelUpdated = async (workspaceId: string, channelId: string) =>
    chat.hub.send(await channelMemberIds(db, channelId), {
      type: "channel.updated",
      workspaceId,
      channelId,
    })

  const mustLoadMessage = async (messageId: string) => {
    const message = await loadMessage(db, messageId)
    if (!message) throw new ApiError("NOT_FOUND", "Message not found")
    return message
  }

  const messageUpdated = async (workspaceId: string, messageId: string) => {
    const message = await mustLoadMessage(messageId)
    chat.hub.send(await channelMemberIds(db, message.channelId), {
      type: "message.updated",
      workspaceId,
      message,
    })
    return message
  }

  const messageDeleted = async (
    channel: { id: string; workspaceId: string },
    message: { id: string; pinnedAt: string | null },
  ) => {
    chat.hub.send(await channelMemberIds(db, channel.id), {
      type: "message.deleted",
      workspaceId: channel.workspaceId,
      channelId: channel.id,
      messageId: message.id,
    })
    // The conversation's pinCount went down.
    if (message.pinnedAt) await channelUpdated(channel.workspaceId, channel.id)
  }

  // Pinning is open to anyone who can write in the conversation. A change also moves the
  // conversation's pinCount, so its members hear channel.updated as well.
  const pin = async (userId: string, messageId: string, pinned: boolean) => {
    const access = await requireMessage(db, userId, messageId)
    if (!access.joined) throw new ApiError("FORBIDDEN", "Join the channel first")
    await assertCanPost(db, access.channel)
    if (!(await setPinned(db, access.message, userId, pinned))) return mustLoadMessage(messageId)
    const { workspaceId, id: channelId } = access.channel
    const message = await messageUpdated(workspaceId, messageId)
    await channelUpdated(workspaceId, channelId)
    return message
  }

  return (
    new Hono<AppEnv>()
      .use(requireUser(db))
      // Upgrades to the chat socket (see chat/socket.ts). Browsers send cookies with socket
      // requests from any site, so the page asking must be this app's.
      .get("/ws", (c) => {
        const origin = c.req.header("origin")
        if (origin && !sameSite(origin, c.req.header("host"), config.publicUrl)) {
          throw new ApiError("FORBIDDEN", "Cross-site socket refused")
        }
        if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
          throw new ApiError("VALIDATION_ERROR", "Expected a WebSocket upgrade")
        }
        const server = c.env as Server<ChatSocketData> | undefined
        const data: ChatSocketData = { userId: c.var.user.id }
        if (!server?.upgrade(c.req.raw, { data })) {
          throw new ApiError("VALIDATION_ERROR", "WebSocket upgrade failed")
        }
        return new Response(null)
      })
      .get("/channels/:channelId", async (c) => {
        const userId = c.var.user.id
        const access = await requireChannel(db, userId, c.req.param("channelId"))
        return c.json({
          channel: await loadChannel(db, userId, access.channel.id),
          members: await channelMembers(db, access.channel.id),
          joined: access.joined,
          canManage: canManage(access, userId),
        })
      })
      .patch("/channels/:channelId", validate("json", patchChannelBody), async (c) => {
        const userId = c.var.user.id
        const access = await requireChannel(db, userId, c.req.param("channelId"))
        assertCanManage(access, userId)
        await updateChannel(db, access.channel.id, c.req.valid("json"))
        await channelUpdated(access.channel.workspaceId, access.channel.id)
        return c.json({ channel: await loadChannel(db, userId, access.channel.id) })
      })
      .delete("/channels/:channelId", async (c) => {
        const userId = c.var.user.id
        const access = await requireChannel(db, userId, c.req.param("channelId"))
        assertCanManage(access, userId)
        const members = await channelMemberIds(db, access.channel.id)
        await db.deleteFrom("chatChannels").where("id", "=", access.channel.id).execute()
        chat.hub.send(members, {
          type: "channel.removed",
          workspaceId: access.channel.workspaceId,
          channelId: access.channel.id,
        })
        return c.body(null, 204)
      })
      .post("/channels/:channelId/join", async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireChannel(db, userId, c.req.param("channelId"))
        if (channel.kind !== "channel" || channel.visibility !== "public") {
          throw new ApiError("FORBIDDEN", "Private channels are invite-only")
        }
        await addChannelMembers(db, channel, [userId])
        await channelUpdated(channel.workspaceId, channel.id)
        return c.json({ channel: await loadChannel(db, userId, channel.id) })
      })
      .post("/channels/:channelId/leave", async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireJoined(db, userId, c.req.param("channelId"))
        if (channel.kind !== "channel") {
          throw new ApiError("VALIDATION_ERROR", "Direct conversations cannot be left")
        }
        const deleted = await removeChannelMember(db, channel, userId)
        chat.hub.send([userId], {
          type: "channel.removed",
          workspaceId: channel.workspaceId,
          channelId: channel.id,
        })
        if (!deleted) await channelUpdated(channel.workspaceId, channel.id)
        return c.body(null, 204)
      })
      // Anyone in a channel can add people to it, private channels included.
      .post("/channels/:channelId/members", validate("json", addChannelMembersBody), async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireJoined(db, userId, c.req.param("channelId"))
        if (channel.kind !== "channel") {
          throw new ApiError("VALIDATION_ERROR", "Direct conversations are between two people")
        }
        await addChannelMembers(db, channel, c.req.valid("json").userIds)
        await channelUpdated(channel.workspaceId, channel.id)
        return c.json({ members: await channelMembers(db, channel.id) })
      })
      .delete("/channels/:channelId/members/:userId", async (c) => {
        const userId = c.var.user.id
        const access = await requireChannel(db, userId, c.req.param("channelId"))
        const target = c.req.param("userId")
        if (target !== userId) assertCanManage(access, userId)
        if (access.channel.kind !== "channel") {
          throw new ApiError("VALIDATION_ERROR", "Direct conversations are between two people")
        }
        if (!(await channelMemberIds(db, access.channel.id)).includes(target)) {
          throw new ApiError("NOT_FOUND", "Not in this channel")
        }
        const deleted = await removeChannelMember(db, access.channel, target)
        chat.hub.send([target], {
          type: "channel.removed",
          workspaceId: access.channel.workspaceId,
          channelId: access.channel.id,
        })
        if (!deleted) await channelUpdated(access.channel.workspaceId, access.channel.id)
        return c.body(null, 204)
      })
      .get("/channels/:channelId/messages", validate("query", listMessagesQuery), async (c) => {
        const { channel } = await requireChannel(db, c.var.user.id, c.req.param("channelId"))
        return c.json(await listMessages(db, channel.id, c.req.valid("query")))
      })
      .post("/channels/:channelId/messages", validate("json", sendMessageBody), async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireJoined(db, userId, c.req.param("channelId"))
        await assertCanPost(db, channel)
        const { message, created, urls } = await sendMessage(
          db,
          channel,
          userId,
          c.req.valid("json"),
        )
        if (created) {
          chat.hub.send(await channelMemberIds(db, channel.id), {
            type: "message.created",
            workspaceId: channel.workspaceId,
            message,
          })
          chat.unfurlLater(channel.workspaceId, message.id, urls)
          push.later(() => chatMessageNotification(db, chat.hub, channel, message))
        }
        return c.json({ message }, created ? 201 : 200)
      })
      // Pinned messages, most recently pinned first.
      .get("/channels/:channelId/pins", async (c) => {
        const { channel } = await requireChannel(db, c.var.user.id, c.req.param("channelId"))
        return c.json({ messages: await listPins(db, channel.id) })
      })
      // Uploads a file for a message the caller is about to send (multipart, one `file`). It
      // stays pending, visible to the uploader only, until a message lists it in attachmentIds;
      // pending files are deleted after a day.
      .post("/channels/:channelId/attachments", chatUploadLimit, async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireJoined(db, userId, c.req.param("channelId"))
        await assertCanPost(db, channel)
        const { pending } = await db
          .selectFrom("chatAttachments")
          .select((eb) => eb.fn.countAll<number>().as("pending"))
          .where("channelId", "=", channel.id)
          .where("uploaderId", "=", userId)
          .where("messageId", "is", null)
          .executeTakeFirstOrThrow()
        if (Number(pending) >= CHAT_PENDING_ATTACHMENTS_MAX) {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Send or remove your ${CHAT_PENDING_ATTACHMENTS_MAX} unsent files first`,
          )
        }
        const file = await readChatFile(c.req.raw)
        return c.json({ attachment: await createAttachment(db, channel.id, userId, file) }, 201)
      })
      .post("/channels/:channelId/read", validate("json", markReadBody), async (c) => {
        const userId = c.var.user.id
        const { channel } = await requireJoined(db, userId, c.req.param("channelId"))
        const seq = Math.min(c.req.valid("json").seq, Number(channel.messageCounter))
        chat.reads.mark(userId, channel.id, seq)
        chat.hub.send([userId], {
          type: "read",
          workspaceId: channel.workspaceId,
          channelId: channel.id,
          seq,
        })
        return c.body(null, 204)
      })
      // One message and its conversation, for whoever can read it (links name messages by seq;
      // clients that only have an id, like the CLI, ask here).
      .get("/messages/:messageId", async (c) => {
        const userId = c.var.user.id
        const { channel, message } = await requireMessage(db, userId, c.req.param("messageId"))
        const [loaded, conversation] = await Promise.all([
          loadMessage(db, message.id),
          loadChannel(db, userId, channel.id),
        ])
        if (!loaded) throw new ApiError("NOT_FOUND", "Message not found")
        return c.json({ message: loaded, channel: conversation })
      })
      .patch("/messages/:messageId", validate("json", editMessageBody), async (c) => {
        const userId = c.var.user.id
        const { channel, message, joined } = await requireMessage(
          db,
          userId,
          c.req.param("messageId"),
        )
        if (message.authorId !== userId || !joined) {
          throw new ApiError("FORBIDDEN", "Only the author can edit a message")
        }
        let { body } = c.req.valid("json")
        if (!body.trim()) {
          // A message of files alone may lose its text, not one with nothing else.
          const file = await db
            .selectFrom("chatAttachments")
            .select("id")
            .where("messageId", "=", message.id)
            .executeTakeFirst()
          if (!file) throw new ApiError("VALIDATION_ERROR", "Write a message")
          body = ""
        }
        const urls = await editMessage(db, channel.workspaceId, message.id, body)
        const edited = await loadMessage(db, message.id)
        if (!edited) throw new ApiError("NOT_FOUND", "Message not found")
        chat.hub.send(await channelMemberIds(db, channel.id), {
          type: "message.updated",
          workspaceId: channel.workspaceId,
          message: edited,
        })
        chat.unfurlLater(channel.workspaceId, message.id, urls)
        return c.json({ message: edited })
      })
      // Authors delete their own messages; workspace owners can delete anyone's.
      .delete("/messages/:messageId", async (c) => {
        const userId = c.var.user.id
        const { channel, message, role } = await requireMessage(
          db,
          userId,
          c.req.param("messageId"),
        )
        if (message.authorId !== userId && role !== "owner") {
          throw new ApiError("FORBIDDEN", "Only the author or a workspace owner can delete it")
        }
        await db.deleteFrom("chatMessages").where("id", "=", message.id).execute()
        await messageDeleted(channel, message)
        return c.body(null, 204)
      })
      // Both idempotent: pinning a pinned message keeps who pinned it and when.
      .put("/messages/:messageId/pin", async (c) =>
        c.json({ message: await pin(c.var.user.id, c.req.param("messageId"), true) }),
      )
      .delete("/messages/:messageId/pin", async (c) =>
        c.json({ message: await pin(c.var.user.id, c.req.param("messageId"), false) }),
      )
      .get("/attachments/:attachmentId", validate("query", attachmentQuery), async (c) => {
        const { attachment } = await requireAttachment(
          db,
          c.var.user.id,
          c.req.param("attachmentId"),
        )
        const file = await attachmentContent(db, attachment.id)
        if (!file) throw new ApiError("NOT_FOUND", "File not found")
        return attachmentResponse(
          file,
          c.req.valid("query").download === "1",
          c.req.header("range"),
        )
      })
      // The uploader removes a pending file; a sent one is removed by the message's author or a
      // workspace owner. A message left with neither text nor files is deleted.
      .delete("/attachments/:attachmentId", async (c) => {
        const userId = c.var.user.id
        const { attachment, channel, role } = await requireAttachment(
          db,
          userId,
          c.req.param("attachmentId"),
        )
        const message = attachment.messageId
          ? await db
              .selectFrom("chatMessages")
              .select(["id", "authorId", "pinnedAt"])
              .where("id", "=", attachment.messageId)
              .executeTakeFirst()
          : undefined
        if (message && message.authorId !== userId && role !== "owner") {
          throw new ApiError(
            "FORBIDDEN",
            "Only the author or a workspace owner can remove a message's files",
          )
        }
        const outcome = await deleteAttachment(db, attachment)
        if (message && outcome === "updated") await messageUpdated(channel.workspaceId, message.id)
        if (message && outcome === "deleted") await messageDeleted(channel, message)
        return c.body(null, 204)
      })
  )
}

// The Origin of a socket request is this app's: the public URL, or the host it was sent to
// (the dev server proxies sockets without rewriting either).
function sameSite(origin: string, host: string | undefined, publicUrl: string) {
  try {
    const o = new URL(origin)
    return o.origin === new URL(publicUrl).origin || (host !== undefined && o.host === host)
  } catch {
    return false
  }
}
