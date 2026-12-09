import type { ServerWebSocket, WebSocketHandler } from "bun"
import type { Db } from "../db"
import type { ChatRuntime } from "./runtime"
import type { ChatClientEvent } from "./schemas"
import { channelMemberIds, coMemberIds, requireJoined } from "./service"

export type ChatSocketData = { userId: string }

// Bun's handler for the chat sockets that /api/chat/ws upgrades (see routes/chat.ts). The
// socket only pushes events; everything that changes data goes through the HTTP API.
export function chatWebSocket(db: Db, chat: ChatRuntime): WebSocketHandler<ChatSocketData> {
  const presence = async (userId: string, online: boolean) =>
    chat.hub.send(await coMemberIds(db, userId), { type: "presence", userId, online })

  return {
    // Idle connections behind proxies are dropped after a minute or so; Bun pings for us.
    idleTimeout: 120,
    sendPings: true,
    async open(ws) {
      const { userId } = ws.data
      const first = chat.hub.add(userId, ws)
      const coMembers = await coMemberIds(db, userId)
      ws.send(JSON.stringify({ type: "hello", userId, online: chat.hub.onlineAmong(coMembers) }))
      if (first) chat.hub.send(coMembers, { type: "presence", userId, online: true }, ws)
    },
    async message(ws, raw) {
      let event: ChatClientEvent
      try {
        event = JSON.parse(String(raw))
      } catch {
        return
      }
      if (event?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }))
      } else if (event?.type === "typing" && typeof event.channelId === "string") {
        await typing(ws, event.channelId).catch(() => {})
      } else if (event?.type === "attention") {
        chat.hub.setAttentive(ws, typeof event.workspaceId === "string" ? event.workspaceId : null)
      }
    },
    close(ws) {
      if (chat.hub.remove(ws.data.userId, ws)) void presence(ws.data.userId, false).catch(() => {})
    },
  }

  async function typing(ws: ServerWebSocket<ChatSocketData>, channelId: string) {
    const { userId } = ws.data
    const { channel } = await requireJoined(db, userId, channelId)
    const others = (await channelMemberIds(db, channelId)).filter((id) => id !== userId)
    chat.hub.send(others, {
      type: "typing",
      workspaceId: channel.workspaceId,
      channelId,
      userId,
    })
  }
}
