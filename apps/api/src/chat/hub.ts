import type { ChatServerEvent } from "./schemas"

export type ChatSocket = {
  send(data: string): void
  close(code?: number, reason?: string): void
}

// The open chat sockets of this process, by user. Intesa runs as one service (ADR 0001), so
// fanning out in memory reaches every connected client.
export class ChatHub {
  private readonly sockets = new Map<string, Set<ChatSocket>>()
  // Sockets whose tab says it is visible and focused (the "attention" client event), with the
  // workspace it shows.
  private readonly attentive = new Map<ChatSocket, string>()

  // True when this was the user's first socket, i.e. they just came online.
  add(userId: string, socket: ChatSocket): boolean {
    let set = this.sockets.get(userId)
    const first = !set
    if (!set) {
      set = new Set()
      this.sockets.set(userId, set)
    }
    set.add(socket)
    return first
  }

  // True when this was the user's last socket, i.e. they just went offline.
  remove(userId: string, socket: ChatSocket): boolean {
    this.attentive.delete(socket)
    const set = this.sockets.get(userId)
    if (!set?.delete(socket)) return false
    if (set.size > 0) return false
    this.sockets.delete(userId)
    return true
  }

  isOnline(userId: string) {
    return this.sockets.has(userId)
  }

  // `workspaceId` is the workspace the tab shows while visible and focused, null otherwise.
  setAttentive(socket: ChatSocket, workspaceId: string | null) {
    if (workspaceId) this.attentive.set(socket, workspaceId)
    else this.attentive.delete(socket)
  }

  // True while one of the user's tabs is visible, focused and showing this workspace, so the
  // app's own toasts reach them (they are shown for the current workspace only) and a push
  // notification would only repeat them.
  isAttentive(userId: string, workspaceId: string) {
    for (const socket of this.sockets.get(userId) ?? []) {
      if (this.attentive.get(socket) === workspaceId) return true
    }
    return false
  }

  onlineAmong(userIds: Iterable<string>): string[] {
    return [...userIds].filter((id) => this.sockets.has(id))
  }

  get connectionCount() {
    let n = 0
    for (const set of this.sockets.values()) n += set.size
    return n
  }

  send(userIds: Iterable<string>, event: ChatServerEvent, except?: ChatSocket) {
    const data = JSON.stringify(event)
    for (const userId of new Set(userIds)) {
      for (const socket of this.sockets.get(userId) ?? []) {
        if (socket === except) continue
        try {
          socket.send(data)
        } catch {
          // A socket closing under us; its close handler removes it.
        }
      }
    }
  }

  // Closes every socket (on shutdown); clients reconnect to the next process.
  closeAll(code: number, reason: string) {
    for (const set of this.sockets.values()) {
      for (const socket of set) {
        try {
          socket.close(code, reason)
        } catch {}
      }
    }
    this.sockets.clear()
    this.attentive.clear()
  }
}
