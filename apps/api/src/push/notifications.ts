import type { ChatHub } from "../chat/hub"
import { type ChatMessage, MENTION_PATTERN } from "../chat/schemas"
import { type ChannelRow, channelMemberIds } from "../chat/service"
import type { Db } from "../db"
import type { Notification } from "./service"

const PREVIEW_MAX = 180

// The message as one line of plain text for a notification: mentions become names, Markdown
// marks and link targets are dropped, and long text is cut.
export function chatPreview(
  message: Pick<ChatMessage, "body" | "attachments">,
  names: Map<string, string>,
) {
  const text = message.body
    .replace(MENTION_PATTERN, (_, id: string) => `@${names.get(id) ?? "someone"}`)
    .replace(/^(```|~~~)[^\n]*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (text) return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : text
  const files = message.attachments.length
  return files === 1 ? "Sent a file" : `Sent ${files} files`
}

/**
 * A new chat message notifies what the in-app toasts do (ADR 0038): the other people in a direct
 * conversation, and members of a channel it mentions. Someone looking at that workspace right
 * now (a visible, focused tab) gets the toast instead.
 */
export async function chatMessageNotification(
  db: Db,
  hub: ChatHub,
  channel: ChannelRow,
  message: ChatMessage,
): Promise<Notification | null> {
  const direct = channel.kind === "direct"
  const userIds = (await channelMemberIds(db, channel.id)).filter(
    (id) =>
      id !== message.author.id &&
      (direct || message.mentions.includes(id)) &&
      !hub.isAttentive(id, channel.workspaceId),
  )
  if (userIds.length === 0) return null

  const [workspace, mentioned] = await Promise.all([
    db
      .selectFrom("workspaces")
      .select("slug")
      .where("id", "=", channel.workspaceId)
      .executeTakeFirstOrThrow(),
    message.mentions.length
      ? db.selectFrom("users").select(["id", "name"]).where("id", "in", message.mentions).execute()
      : [],
  ])
  const names = new Map(mentioned.map((u) => [u.id, u.name]))
  return {
    userIds,
    payload: {
      title: direct ? message.author.name : `${message.author.name} in #${channel.name}`,
      body: chatPreview(message, names),
      url: `/w/${workspace.slug}/chat/${channel.id}`,
      tag: `chat:${channel.id}`,
    },
  }
}

// People newly assigned to a task are told, except whoever assigned them.
export async function taskAssignedNotification(
  db: Db,
  taskId: string,
  assignedIds: string[],
  actorId: string,
): Promise<Notification | null> {
  const userIds = [...new Set(assignedIds)].filter((id) => id !== actorId)
  if (userIds.length === 0) return null
  const [task, actor] = await Promise.all([
    db
      .selectFrom("tasks")
      .innerJoin("projects", "projects.id", "tasks.projectId")
      .innerJoin("workspaces", "workspaces.id", "tasks.workspaceId")
      .select([
        "tasks.title",
        "tasks.number",
        "projects.key",
        "projects.id as projectId",
        "workspaces.slug",
      ])
      .where("tasks.id", "=", taskId)
      .executeTakeFirst(),
    db.selectFrom("users").select("name").where("id", "=", actorId).executeTakeFirst(),
  ])
  if (!task) return null
  return {
    userIds,
    payload: {
      title: `${actor?.name ?? "Someone"} assigned you ${task.key}-${task.number}`,
      body: task.title,
      url: `/w/${task.slug}/projects/${task.projectId}?task=${taskId}`,
      tag: `task:${taskId}`,
    },
  }
}
