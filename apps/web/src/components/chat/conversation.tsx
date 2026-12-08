import { CHAT_ATTACHMENTS_MAX, CHAT_SIZE_LIMITS } from "@intesa/api/schemas"
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { Paperclip } from "lucide-react"
import {
  type DragEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { errorMessage } from "@/components/page"
import { Skeleton } from "@/components/skeleton"
import { Button, buttonClass } from "@/components/ui/button"
import { FormError } from "@/components/ui/field"
import { ApiError } from "@/lib/api"
import {
  type ChannelDetail,
  type ChatConversations,
  chatApi,
  chatKeys,
  type MessageWindow,
} from "@/lib/chat/api"
import { applyRead } from "@/lib/chat/cache"
import { outboxSnapshot, subscribeOutbox } from "@/lib/chat/outbox"
import { PAGE_SURFACE, useChat } from "@/lib/chat/provider"
import { channelQuery, conversationsQuery, messagesQuery } from "@/lib/chat/queries"
import { documentContext, typeToFocus } from "@/lib/chat/type-to-focus"
import { typingLabel } from "@/lib/chat/typing"
import { membersQuery, meQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { Composer, type ComposerHandle } from "./composer"
import { ConversationHeader } from "./conversation-header"
import { type JumpTarget, MessageList } from "./message-list"

/** Whether the tab is visible and focused, i.e. someone could be reading it. */
function useAttention(): boolean {
  const [attentive, setAttentive] = useState(
    () => document.visibilityState === "visible" && document.hasFocus(),
  )
  useEffect(() => {
    const update = () => setAttentive(document.visibilityState === "visible" && document.hasFocus())
    window.addEventListener("focus", update)
    window.addEventListener("blur", update)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.removeEventListener("focus", update)
      window.removeEventListener("blur", update)
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  return attentive
}

/** Names of workspace members, plus channel members who may have left the workspace. */
function useNames(workspaceId: string, detail: ChannelDetail | undefined) {
  const members = useQuery(membersQuery(workspaceId)).data
  return useMemo(() => {
    const names = new Map<string, string>()
    for (const m of detail?.members ?? []) names.set(m.id, m.name)
    for (const m of members ?? []) names.set(m.userId, m.name)
    return names
  }, [members, detail?.members])
}

export function Conversation({ channelId, at }: { channelId: string; at?: number }) {
  const detail = useQuery(channelQuery(channelId))
  if (detail.isPending) return <ConversationSkeleton />
  if (detail.isError) return <ConversationMissing error={detail.error} />
  return <ConversationPage detail={detail.data} at={at} />
}

function ConversationPage({ detail, at }: { detail: ChannelDetail; at?: number }) {
  const composer = useRef<ComposerHandle>(null)
  useTypeToFocus(composer)
  return (
    <ConversationBody
      detail={detail}
      surface={PAGE_SURFACE}
      at={at}
      header={<ConversationHeader detail={detail} />}
      composerRef={composer}
      autoFocus={matchMedia("(pointer: fine)").matches}
    />
  )
}

/**
 * Keys typed while nothing in particular has focus go to the message box, Slack-style, so a
 * click on the conversation never costs the next keystroke. The key is not swallowed: focus
 * moves first and the character lands in the box.
 */
function useTypeToFocus(composer: RefObject<ComposerHandle | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typeToFocus(e, documentContext(e))) composer.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [composer])
}

/**
 * A conversation's messages, typing notice and message box, with everything that keeps them
 * honest: marking it read, the "New" divider, unsent messages, editing and dropped files.
 * Shared by the chat page and the dock popups; `surface` tells the provider which of them is
 * showing it, and an inactive one (a collapsed popup) neither counts as reading nor marks read.
 */
export function ConversationBody({
  detail,
  surface,
  at,
  active = true,
  compact = false,
  header,
  composerRef,
  autoFocus,
}: {
  detail: ChannelDetail
  surface: string
  /** Seq of a message to jump to (search results, chat page only). */
  at?: number
  active?: boolean
  /** Narrow, for a popup. */
  compact?: boolean
  header?: ReactNode
  composerRef?: RefObject<ComposerHandle | null>
  autoFocus?: boolean
}) {
  const { workspace, meId, setViewing, send, sendTyping } = useChat()
  const { data: me } = useSuspenseQuery(meQuery)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { channel, joined } = detail
  const channelId = channel.id
  // Stable across renders: effects below depend on it.
  const key = useMemo(() => chatKeys.messages(channelId), [channelId])
  const names = useNames(workspace.id, detail)
  const attentive = useAttention()
  const [atBottom, setAtBottom] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [target, setTarget] = useState<JumpTarget | null>(null)

  // Jumping to a search result: load the messages around it unless they are already here,
  // then drop the seq from the address so a reload opens the conversation normally.
  useEffect(() => {
    if (at === undefined) return
    let cancelled = false
    void (async () => {
      const cached = qc.getQueryData<MessageWindow>(key)
      if (!cached?.messages.some((m) => m.seq === at)) {
        await qc.cancelQueries({ queryKey: key, exact: true })
        try {
          const page = await chatApi.messages(channelId, { around: at })
          if (cancelled) return
          qc.setQueryData(key, page)
        } catch {}
      }
      if (cancelled) return
      setTarget({ seq: at, token: Date.now() })
      void navigate({
        to: "/w/$slug/chat/$channelId",
        params: { slug: workspace.slug, channelId },
        search: {},
        replace: true,
        // The message list scrolls itself to the message; the router restoring the log's earlier
        // position for this address would scroll it straight back.
        resetScroll: false,
      })
    })()
    return () => {
      cancelled = true
    }
  }, [at, qc, key, channelId, navigate, workspace.slug])

  const messages = useQuery({
    ...messagesQuery(qc, channelId),
    enabled: at === undefined,
    // The socket only carries a channel's events to its members, so someone reading a public
    // channel before joining it asks for new messages instead.
    refetchInterval: joined ? false : 10_000,
  })

  // A window opened around an old message is not where the conversation should reopen.
  useEffect(
    () => () => {
      if (qc.getQueryData<MessageWindow>(key)?.hasNewer)
        qc.removeQueries({ queryKey: key, exact: true })
    },
    [qc, key],
  )

  const outbox = useSyncExternalStore(subscribeOutbox, outboxSnapshot, outboxSnapshot)
  const pending = useMemo(
    () => outbox.filter((e) => e.channelId === channelId && e.userId === meId),
    [outbox, channelId, meId],
  )

  // Where the "New" divider goes: the read position as it was when the conversation opened
  // (or, for a popup, when it was last expanded).
  const summary = useQuery({
    ...conversationsQuery(workspace.id),
    select: (d) => d.conversations.find((c) => c.id === channelId),
  }).data
  const readPosition = useCallback(() => {
    const known = qc
      .getQueryData<ChatConversations>(chatKeys.conversations(workspace.id))
      ?.conversations.find((c) => c.id === channelId)
    return known ? (known.unread > 0 ? known.lastReadSeq : null) : undefined
  }, [qc, workspace.id, channelId])
  const [unreadAfterSeq, setUnreadAfterSeq] = useState<number | null | undefined>(readPosition)
  useEffect(() => {
    if (unreadAfterSeq !== undefined || !summary) return
    setUnreadAfterSeq(summary.unread > 0 ? summary.lastReadSeq : null)
  }, [summary, unreadAfterSeq])
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) setUnreadAfterSeq(readPosition())
    wasActive.current = active
  }, [active, readPosition])

  useEffect(() => {
    setViewing(surface, active ? { channelId, atBottom } : null)
  }, [setViewing, surface, active, channelId, atBottom])
  useEffect(() => () => setViewing(surface, null), [setViewing, surface])

  // Read up to the newest message while it is on screen in a focused tab.
  const win = messages.data
  const newestSeq = win && !win.hasNewer ? (win.messages.at(-1)?.seq ?? 0) : 0
  const marked = useRef(0)
  useEffect(() => {
    if (!joined || !active || !attentive || !atBottom || newestSeq === 0) return
    if (newestSeq <= Math.max(marked.current, summary?.lastReadSeq ?? 0)) return
    const timer = setTimeout(() => {
      marked.current = newestSeq
      applyRead(qc, workspace.id, channelId, newestSeq)
      chatApi.markRead(channelId, newestSeq).catch(() => {
        marked.current = 0
      })
    }, 300)
    return () => clearTimeout(timer)
  }, [
    joined,
    active,
    attentive,
    atBottom,
    newestSeq,
    summary?.lastReadSeq,
    qc,
    workspace.id,
    channelId,
  ])

  const editLast = useCallback(() => {
    const mine = win?.messages.findLast((m) => m.author.id === meId)
    if (mine) setEditingId(mine.id)
  }, [win, meId])

  const label = conversationLabel(detail)

  const ownComposer = useRef<ComposerHandle>(null)
  const composer = composerRef ?? ownComposer
  const drop = useFileDrop(joined, (files) => composer.current?.addFiles(files))

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" {...drop.handlers}>
      {drop.over && <DropOverlay compact={compact} />}
      {header}
      {win ? (
        <MessageList
          channelId={channelId}
          label={`Messages in ${label}`}
          window={win}
          pending={pending}
          me={me}
          names={names}
          canModerate={workspace.role === "owner"}
          canPin={joined}
          unreadAfterSeq={unreadAfterSeq ?? null}
          target={target}
          editingId={editingId}
          onEditingChange={setEditingId}
          onAtBottomChange={setAtBottom}
        />
      ) : messages.isError ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <FormError message={errorMessage(messages.error)} />
        </div>
      ) : (
        <MessagesSkeleton rows={compact ? 2 : 3} />
      )}
      <div className={cn("shrink-0", compact ? "px-2 pb-2" : "px-3 pb-3 sm:px-4")}>
        <TypingIndicator channelId={channelId} names={names} />
        {joined ? (
          <Composer
            key={channelId}
            ref={composer}
            label={`Message ${label}`}
            workspaceId={workspace.id}
            channelId={channelId}
            draftKey={channelId}
            autoFocus={autoFocus}
            onSubmit={(body, attachments) => send(channelId, body, attachments)}
            onTyping={() => sendTyping(channelId)}
            onEditLast={editLast}
          />
        ) : (
          <JoinBar detail={detail} compact={compact} />
        )}
      </div>
    </div>
  )
}

/** "#general", or the other person's name for a direct message. */
function conversationLabel({ channel }: Pick<ChannelDetail, "channel">): string {
  return channel.kind === "direct"
    ? (channel.otherUser?.name ?? "Direct message")
    : `#${channel.name}`
}

const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files")

/**
 * Files dragged over the conversation: `over` while they are, and `onFiles` when dropped.
 * Text, links and other drags pass by untouched.
 */
function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false)
  // dragenter and dragleave fire for every child crossed; count them to know when it left.
  const depth = useRef(0)
  const handlers = enabled
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!carriesFiles(e)) return
          e.preventDefault()
          depth.current++
          setOver(true)
        },
        onDragOver: (e: DragEvent) => {
          if (!carriesFiles(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = "copy"
        },
        onDragLeave: (e: DragEvent) => {
          if (!carriesFiles(e)) return
          depth.current = Math.max(0, depth.current - 1)
          if (depth.current === 0) setOver(false)
        },
        onDrop: (e: DragEvent) => {
          if (!carriesFiles(e)) return
          e.preventDefault()
          depth.current = 0
          setOver(false)
          onFiles([...e.dataTransfer.files])
        },
      }
    : {}
  // A drag cancelled with Escape, or dropped outside the window, ends without a dragleave here.
  useEffect(() => {
    if (!over) return
    const reset = () => {
      depth.current = 0
      setOver(false)
    }
    window.addEventListener("dragend", reset)
    window.addEventListener("drop", reset)
    return () => {
      window.removeEventListener("dragend", reset)
      window.removeEventListener("drop", reset)
    }
  }, [over])
  return { over, handlers }
}

function DropOverlay({ compact }: { compact: boolean }) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-ring/60 bg-background/85 backdrop-blur-[2px] animate-in fade-in-0 duration-100",
        compact ? "inset-1" : "inset-2",
      )}
    >
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5">
          <Paperclip />
        </span>
        <p className="text-sm font-medium">Drop files to attach</p>
        <p className="text-xs text-muted-foreground">
          Up to {CHAT_ATTACHMENTS_MAX} files, {CHAT_SIZE_LIMITS}
        </p>
      </div>
    </div>
  )
}

function TypingIndicator({
  channelId,
  names,
}: {
  channelId: string
  names: ReadonlyMap<string, string>
}) {
  const { typing } = useChat()
  const ids = useSyncExternalStore(
    typing.subscribe,
    () => typing.get(channelId),
    () => typing.get(channelId),
  )
  const text = typingLabel(ids.map((id) => names.get(id) ?? "Someone"))
  return (
    <div
      aria-live="polite"
      className="h-5 truncate px-1 text-[11px] leading-5 text-subtle-foreground"
    >
      {text}
    </div>
  )
}

function JoinBar({ detail, compact }: { detail: ChannelDetail; compact: boolean }) {
  const { workspace } = useChat()
  const qc = useQueryClient()
  const join = useMutation({
    mutationFn: () => chatApi.join(detail.channel.id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: chatKeys.channel(detail.channel.id) })
      void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspace.id) })
    },
  })
  return (
    <div
      className={cn(
        "flex flex-wrap items-center rounded-xl border border-border bg-muted/40",
        compact ? "gap-2 px-3 py-2" : "gap-3 px-4 py-3",
      )}
    >
      <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
        {compact ? (
          "Join to post here."
        ) : (
          <>
            You are viewing{" "}
            <span className="font-medium text-foreground">#{detail.channel.name}</span>. Join to
            post messages.
          </>
        )}
      </p>
      <FormError message={join.error ? errorMessage(join.error) : null} />
      <Button variant="primary" size="sm" pending={join.isPending} onClick={() => join.mutate()}>
        Join channel
      </Button>
    </div>
  )
}

function ConversationMissing({ error }: { error: Error }) {
  const { workspace } = useChat()
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 403)
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-sm font-medium">
        {gone ? "This conversation is not available." : "Couldn't load this conversation."}
      </p>
      <p className="max-w-xs text-xs text-muted-foreground">
        {gone ? "It may have been deleted, or you are not in it." : errorMessage(error)}
      </p>
      <Link
        to="/w/$slug/chat"
        params={{ slug: workspace.slug }}
        className={cn(buttonClass("outline", "sm"), "mt-2")}
      >
        Back to chat
      </Link>
    </div>
  )
}

function ConversationSkeleton() {
  return (
    <div role="status" aria-label="Loading conversation" className="flex flex-1 flex-col">
      <div className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Skeleton className="h-4 w-40" />
      </div>
      <MessagesSkeleton />
    </div>
  )
}

export function MessagesSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden className="flex flex-1 flex-col justify-end gap-4 p-4">
      {[0, 1, 2].slice(0, rows).map((i) => (
        <div key={i} className="flex gap-2.5">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  )
}
