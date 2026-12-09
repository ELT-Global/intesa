import {
  CHAT_RESTART_CLOSE_CODE,
  type ChatClientEvent,
  type ChatServerEvent,
} from "@intesa/api/schemas"
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate, useRouter } from "@tanstack/react-router"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { notify } from "@/components/mutation-error-notice"
import { Avatar } from "@/components/ui/avatar"
import { toast } from "@/components/ui/toast"
import { keys, type Member, type Workspace } from "../api"
import { type ChatAttachment, type ChatConversations, type ChatMessage, chatKeys } from "./api"
import { previewOfMessage } from "./attachments"
import {
  applyChannelRemoved,
  applyChannelUpdated,
  applyCreated,
  applyDeleted,
  applyRead,
  applyUpdated,
} from "./cache"
import { dock, isChatPath } from "./dock"
import { enqueue, flushOutbox, retryOutbox, setOutboxNotice, settleOutbox } from "./outbox"
import { conversationsQuery } from "./queries"
import { chatBadge } from "./summaries"
import { TYPING_SEND_EVERY_MS, TypingStore } from "./typing"

/** The conversation on screen, and whether its newest messages are in view. */
export type Viewing = { channelId: string; atBottom: boolean }

/** The chat page's own conversation; each dock popup reports under its own key. */
export const PAGE_SURFACE = "page"

type ChatContextValue = {
  workspace: Workspace
  meId: string
  connected: boolean
  online: ReadonlySet<string>
  typing: TypingStore
  sendTyping: (channelId: string) => void
  /** Where a conversation is on screen: the page, or an expanded popup (`surface`). */
  setViewing: (surface: string, viewing: Viewing | null) => void
  send: (channelId: string, body: string, attachments: ChatAttachment[]) => void
  retry: (clientId: string) => void
}

const ChatContext = createContext<ChatContextValue | null>(null)

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext)
  if (!value) throw new Error("useChat outside ChatProvider")
  return value
}

const PING_EVERY_MS = 25_000
// No pong for this long means the connection died without closing (sleep, network change).
const DEAD_AFTER_MS = 60_000

function reconnectDelay(attempt: number, code: number): number {
  // A deploy restarts the server in moments; otherwise back off, with jitter so a fleet of
  // tabs does not reconnect in lockstep.
  if (code === CHAT_RESTART_CLOSE_CODE && attempt === 0) return 500
  const base = Math.min(30_000, 1000 * 2 ** attempt)
  return base / 2 + Math.random() * (base / 2)
}

const socketUrl = () =>
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/chat/ws`

const attentive = () => document.visibilityState === "visible" && document.hasFocus()

function memberName(qc: QueryClient, workspaceId: string, userId: string) {
  return qc.getQueryData<Member[]>(keys.members(workspaceId))?.find((m) => m.userId === userId)
    ?.name
}

/**
 * One chat socket per tab, for the whole workspace: it keeps the chat caches current, counts
 * unread messages for the nav badge and the tab title, shows toasts for direct messages and
 * mentions that arrive while you are looking elsewhere, and tells the chat dock (lib/chat/dock)
 * about every message from someone else.
 */
export function ChatProvider({
  workspace,
  meId,
  children,
}: {
  workspace: Workspace
  meId: string
  children: ReactNode
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const [connected, setConnected] = useState(false)
  const [socketOnline, setSocketOnline] = useState<ReadonlySet<string> | null>(null)
  const [typing] = useState(() => new TypingStore())
  const socket = useRef<WebSocket | null>(null)
  const viewing = useRef(new Map<string, Viewing>())
  const lastTyping = useRef(new Map<string, number>())

  const { data } = useQuery({
    ...conversationsQuery(workspace.id),
    // Without the socket nothing pushes changes, so fall back to asking now and then.
    refetchInterval: connected ? false : 30_000,
  })

  const latest = useRef({ workspace, meId, navigate, router })
  latest.current = { workspace, meId, navigate, router }

  const onScreen = useCallback(
    (channelId: string, atBottom = false) =>
      [...viewing.current.values()].some(
        (v) => v.channelId === channelId && (!atBottom || v.atBottom),
      ),
    [],
  )
  const isReading = useCallback(
    (channelId: string) => onScreen(channelId, true) && attentive(),
    [onScreen],
  )

  const notifyMessage = useCallback(
    async (workspaceId: string, message: ChatMessage) => {
      const { workspace, meId, navigate, router } = latest.current
      if (workspaceId !== workspace.id || message.author.id === meId) return
      const key = chatKeys.conversations(workspaceId)
      let summary = qc
        .getQueryData<ChatConversations>(key)
        ?.conversations.find((c) => c.id === message.channelId)
      if (!summary) {
        // A conversation new to us (a first direct message): ask what it is.
        const fresh = await qc
          .fetchQuery({ ...conversationsQuery(workspaceId), staleTime: 0 })
          .catch(() => null)
        summary = fresh?.conversations.find((c) => c.id === message.channelId)
      }
      const direct = summary?.kind === "direct"
      const mentionsMe = message.mentions.includes(meId)
      dock.arrive(workspaceId, { channelId: message.channelId, direct, mentionsMe })
      if (!direct && !mentionsMe) return
      // Already in front of them: on the page, or in a popup (perhaps just brought back up).
      const onChat = isChatPath(router.state.location.pathname)
      const inPopup =
        !onChat &&
        dock.get(workspaceId).some((p) => p.channelId === message.channelId && !p.collapsed)
      if ((onScreen(message.channelId) || inPopup) && attentive()) return
      const nameOf = (id: string) => memberName(qc, workspaceId, id)
      toast({
        id: `chat-${message.channelId}`,
        title: direct
          ? message.author.name
          : `${message.author.name} in #${summary?.name ?? "a channel"}`,
        description: previewOfMessage(message, nameOf),
        icon: <Avatar name={message.author.name} src={message.author.avatarUrl} size="lg" />,
        // Away from the chat page it opens in a popup, so you can answer without leaving.
        onSelect: () => {
          if (!isChatPath(router.state.location.pathname)) {
            dock.open(workspaceId, message.channelId, { focus: true })
            return
          }
          void navigate({
            to: "/w/$slug/chat/$channelId",
            params: { slug: workspace.slug, channelId: message.channelId },
          })
        },
      })
    },
    [qc, onScreen],
  )

  const handle = useCallback(
    (event: ChatServerEvent) => {
      const { meId, workspace, navigate } = latest.current
      switch (event.type) {
        case "hello":
          setSocketOnline(new Set(event.online))
          break
        case "presence":
          setSocketOnline((prev) => {
            const next = new Set(prev ?? [])
            if (event.online) next.add(event.userId)
            else next.delete(event.userId)
            return next
          })
          break
        case "message.created":
          settleOutbox(event.message.clientId)
          typing.stop(event.message.channelId, event.message.author.id)
          applyCreated(qc, event.workspaceId, event.message, {
            meId,
            reading: isReading(event.message.channelId),
          })
          void notifyMessage(event.workspaceId, event.message)
          break
        case "message.updated":
          applyUpdated(qc, event.workspaceId, event.message)
          break
        case "message.deleted":
          applyDeleted(qc, event.workspaceId, event.channelId, event.messageId)
          break
        case "channel.updated":
          applyChannelUpdated(qc, event.workspaceId, event.channelId)
          break
        case "channel.removed":
          applyChannelRemoved(qc, event.workspaceId, event.channelId)
          dock.close(event.workspaceId, event.channelId)
          if (
            viewing.current.get(PAGE_SURFACE)?.channelId === event.channelId &&
            event.workspaceId === workspace.id
          ) {
            viewing.current.delete(PAGE_SURFACE)
            void navigate({ to: "/w/$slug/chat", params: { slug: workspace.slug } })
          }
          break
        case "read":
          applyRead(qc, event.workspaceId, event.channelId, event.seq)
          break
        case "typing":
          if (event.userId !== meId) typing.start(event.channelId, event.userId)
          break
        case "pong":
          break
      }
    },
    [qc, typing, isReading, notifyMessage],
  )

  const handleRef = useRef(handle)
  handleRef.current = handle

  useEffect(() => {
    let stopped = false
    let attempt = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let pingTimer: ReturnType<typeof setInterval> | undefined
    let lastHeard = Date.now()

    const connect = () => {
      clearTimeout(retryTimer)
      const ws = new WebSocket(socketUrl())
      socket.current = ws
      ws.onopen = () => {
        attempt = 0
        lastHeard = Date.now()
        setConnected(true)
        // Whatever happened while we were away is fetched again; unsent messages go out.
        void qc.invalidateQueries({ queryKey: chatKeys.all })
        void flushOutbox(qc, latest.current.meId)
        send(ws, attention(latest.current.workspace.id))
        pingTimer = setInterval(() => {
          if (Date.now() - lastHeard > DEAD_AFTER_MS) ws.close()
          else send(ws, { type: "ping" })
        }, PING_EVERY_MS)
      }
      ws.onmessage = (e) => {
        lastHeard = Date.now()
        let event: ChatServerEvent
        try {
          event = JSON.parse(String(e.data))
        } catch {
          return
        }
        handleRef.current(event)
      }
      ws.onclose = (e) => {
        clearInterval(pingTimer)
        if (socket.current === ws) socket.current = null
        setConnected(false)
        if (stopped) return
        retryTimer = setTimeout(connect, reconnectDelay(attempt++, e.code))
      }
    }

    // Coming back online or to the tab is a good moment to try at once.
    const wake = () => {
      if (stopped || socket.current) return
      attempt = 0
      connect()
    }
    const onOnline = () => {
      wake()
      void flushOutbox(qc, latest.current.meId)
    }
    // While this tab is visible and focused the server sends no push notifications: the toasts
    // here already show what arrives.
    const reportAttention = () => {
      if (socket.current) send(socket.current, attention(latest.current.workspace.id))
    }
    const onVisible = () => {
      reportAttention()
      if (document.visibilityState === "visible") wake()
    }
    window.addEventListener("online", onOnline)
    window.addEventListener("focus", reportAttention)
    window.addEventListener("blur", reportAttention)
    document.addEventListener("visibilitychange", onVisible)
    connect()
    return () => {
      stopped = true
      clearTimeout(retryTimer)
      clearInterval(pingTimer)
      window.removeEventListener("online", onOnline)
      window.removeEventListener("focus", reportAttention)
      window.removeEventListener("blur", reportAttention)
      document.removeEventListener("visibilitychange", onVisible)
      socket.current?.close()
      socket.current = null
    }
  }, [qc])

  const badge = chatBadge(data?.conversations ?? [])
  useTitleCount(badge.count)

  const sendTyping = useCallback((channelId: string) => {
    const ws = socket.current
    const now = Date.now()
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (now - (lastTyping.current.get(channelId) ?? 0) < TYPING_SEND_EVERY_MS) return
    lastTyping.current.set(channelId, now)
    send(ws, { type: "typing", channelId })
  }, [])

  const setViewing = useCallback((surface: string, next: Viewing | null) => {
    if (next) viewing.current.set(surface, next)
    else viewing.current.delete(surface)
  }, [])

  const workspaceId = workspace.id
  const sendMessage = useCallback(
    (channelId: string, body: string, attachments: ChatAttachment[]) => {
      // The next keystroke in this conversation starts a new typing notice.
      lastTyping.current.delete(channelId)
      enqueue(qc, latest.current.meId, { channelId, workspaceId, body, attachments })
    },
    [qc, workspaceId],
  )
  useEffect(() => {
    setOutboxNotice((message) => notify(message, "error"))
    return () => setOutboxNotice(() => {})
  }, [])
  const retry = useCallback(
    (clientId: string) => retryOutbox(qc, latest.current.meId, clientId),
    [qc],
  )

  const fallbackOnline = data?.online
  const online = useMemo(
    () => socketOnline ?? new Set(fallbackOnline ?? []),
    [socketOnline, fallbackOnline],
  )

  const value = useMemo(
    (): ChatContextValue => ({
      workspace,
      meId,
      connected,
      online,
      typing,
      sendTyping,
      setViewing,
      send: sendMessage,
      retry,
    }),
    [workspace, meId, connected, online, typing, sendTyping, setViewing, sendMessage, retry],
  )
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
}

const attention = (workspaceId: string): ChatClientEvent => ({
  type: "attention",
  workspaceId: attentive() ? workspaceId : null,
})

function send(ws: WebSocket, event: ChatClientEvent) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event))
}

const COUNT_PREFIX = /^\(\d+\) /

/**
 * Prefixes the tab title with "(n)", and puts n on the installed app's icon. Pages set their own
 * titles as you navigate, so the prefix is put back whenever the <title> changes.
 */
function useTitleCount(count: number) {
  useEffect(() => {
    if ("setAppBadge" in navigator) {
      const badge = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()
      badge.catch(() => {})
    }
  }, [count])
  useEffect(() => {
    const apply = () => {
      const base = document.title.replace(COUNT_PREFIX, "")
      const want = count > 0 ? `(${count}) ${base}` : base
      if (document.title !== want) document.title = want
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      document.title = document.title.replace(COUNT_PREFIX, "")
    }
  }, [count])
}

/** The Chat nav badge for the current workspace. */
export function useChatBadge(workspaceId: string) {
  const { data } = useQuery(conversationsQuery(workspaceId))
  return chatBadge(data?.conversations ?? [])
}
