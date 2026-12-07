import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ArrowDown } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ConfirmDialog } from "@/components/members/confirm-dialog"
import { errorMessage } from "@/components/page"
import {
  type ChatAttachment,
  type ChatMessage,
  type ChatUser,
  chatApi,
  chatKeys,
  type MessageWindow,
} from "@/lib/chat/api"
import { applyDeleted, applyUpdated } from "@/lib/chat/cache"
import { discardOutbox, type OutboxEntry } from "@/lib/chat/outbox"
import { useChat } from "@/lib/chat/provider"
import { buildTimeline, dayLabel } from "@/lib/chat/timeline"
import { appendNewer, prependOlder } from "@/lib/chat/window"
import { cn } from "@/lib/utils"
import { MessageRow, type Row } from "./message-row"
import { usePinMessage } from "./pinned-messages"

// Within this distance of the end, the list counts as scrolled to the bottom.
const NEAR_BOTTOM_PX = 80
// Within this distance of the top, older messages are fetched.
const NEAR_TOP_PX = 400

export type JumpTarget = { seq: number; token: number }

export function MessageList({
  channelId,
  label,
  window: win,
  pending,
  me,
  names,
  canModerate,
  canPin,
  unreadAfterSeq,
  target,
  editingId,
  onEditingChange,
  onAtBottomChange,
}: {
  channelId: string
  /** Accessible name of the log, e.g. "Messages in #general". */
  label: string
  window: MessageWindow
  pending: readonly OutboxEntry[]
  me: ChatUser
  names: ReadonlyMap<string, string>
  /** Workspace owners can delete anyone's message. */
  canModerate: boolean
  /** Can post here, and so pin. */
  canPin: boolean
  /** Read position when the conversation was opened; the "New" divider goes after it. */
  unreadAfterSeq: number | null
  target: JumpTarget | null
  editingId: string | null
  onEditingChange: (messageId: string | null) => void
  onAtBottomChange: (atBottom: boolean) => void
}) {
  const qc = useQueryClient()
  const { workspace, retry } = useChat()
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [unseen, setUnseen] = useState(0)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [deleting, setDeleting] = useState<ChatMessage | null>(null)
  const [removingFile, setRemovingFile] = useState<{
    message: ChatMessage
    attachment: ChatAttachment
  } | null>(null)
  const loading = useRef(false)
  const stickNext = useRef(false)

  const rows = useMemo((): Row[] => {
    const sentIds = new Set(win.messages.map((m) => m.clientId).filter(Boolean))
    return [
      ...win.messages.map(
        (m): Row => ({
          kind: "sent",
          id: m.id,
          seq: m.seq,
          authorId: m.author.id,
          createdAt: m.createdAt,
          message: m,
        }),
      ),
      // Once the real message is here (by HTTP or socket), its pending copy is not shown.
      ...(win.hasNewer ? [] : pending)
        .filter((e) => !sentIds.has(e.clientId))
        .map(
          (e): Row => ({
            kind: "pending",
            id: e.clientId,
            seq: null,
            authorId: me.id,
            createdAt: e.createdAt,
            entry: e,
          }),
        ),
    ]
  }, [win, pending, me.id])

  const items = useMemo(
    () => buildTimeline(rows, { unreadAfterSeq, meId: me.id }),
    [rows, unreadAfterSeq, me.id],
  )

  // Stable across renders: effects below depend on it.
  const key = useMemo(() => chatKeys.messages(channelId), [channelId])
  const firstSeq = win.messages[0]?.seq
  const lastSeq = win.messages.at(-1)?.seq

  const loadOlder = useCallback(async () => {
    if (loading.current || !win.hasOlder || firstSeq === undefined) return
    loading.current = true
    try {
      const page = await chatApi.messages(channelId, { before: firstSeq })
      qc.setQueryData<MessageWindow>(key, (w) => (w ? prependOlder(w, page) : w))
    } catch {
      // Scrolling up again tries again.
    } finally {
      loading.current = false
    }
  }, [qc, key, channelId, win.hasOlder, firstSeq])

  const loadNewer = useCallback(async () => {
    if (loading.current || !win.hasNewer || lastSeq === undefined) return
    loading.current = true
    try {
      const page = await chatApi.messages(channelId, { after: lastSeq })
      qc.setQueryData<MessageWindow>(key, (w) => (w ? appendNewer(w, page) : w))
    } catch {
    } finally {
      loading.current = false
    }
  }, [qc, key, channelId, win.hasNewer, lastSeq])

  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
    if (bottom !== atBottom.current) {
      atBottom.current = bottom
      onAtBottomChange(bottom)
    }
    if (bottom) setUnseen(0)
    setShowJump(!bottom && (win.hasNewer || el.scrollHeight - el.scrollTop - el.clientHeight > 600))
    if (el.scrollTop < NEAR_TOP_PX) void loadOlder()
    if (bottom) void loadNewer()
  }, [onAtBottomChange, loadOlder, loadNewer, win.hasNewer])

  // Keep the reading position steady as messages come and go.
  const firstKey = rows[0]?.id
  const lastRow = rows.at(-1)
  const lastKey = lastRow?.id
  const prev = useRef<{ first?: string; last?: string; height: number; ready: boolean }>({
    height: 0,
    ready: false,
  })
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const p = prev.current
    if (!p.ready) {
      if (rows.length === 0) return
      p.ready = true
      if (!target) {
        const divider = el.querySelector<HTMLElement>("[data-new-divider]")
        el.scrollTop = divider ? divider.offsetTop - 48 : el.scrollHeight
      }
    } else if (firstKey !== p.first && lastKey === p.last) {
      // Older messages went in above: keep what was on screen where it was.
      el.scrollTop += el.scrollHeight - p.height
    } else if (lastKey !== p.last) {
      const mine = lastRow?.authorId === me.id
      if (atBottom.current || mine || stickNext.current) el.scrollTop = el.scrollHeight
      else setUnseen((n) => n + 1)
      stickNext.current = false
    }
    p.first = firstKey
    p.last = lastKey
    p.height = el.scrollHeight
    measure()
  }, [firstKey, lastKey, rows.length, target, lastRow?.authorId, me.id, measure])

  // Pictures and previews load after the text; stay pinned to the bottom while they do.
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!el || !inner) return
    const observer = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight
      prev.current.height = el.scrollHeight
    })
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  // Jump to a search result once it is loaded, and mark it for a moment.
  const jumped = useRef<number | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again whenever the rows change, until the target is rendered
  useLayoutEffect(() => {
    if (!target || jumped.current === target.token) return
    const node = scroller.current?.querySelector<HTMLElement>(`[data-seq="${target.seq}"]`)
    if (!node) return
    jumped.current = target.token
    node.scrollIntoView({ block: "center" })
    setHighlight(target.seq)
    measure()
  }, [target, rows, measure])
  useEffect(() => {
    if (highlight === null) return
    const timer = setTimeout(() => setHighlight(null), 2000)
    return () => clearTimeout(timer)
  }, [highlight])

  function jumpToLatest() {
    const el = scroller.current
    if (!el) return
    if (win.hasNewer) {
      // The window was opened around an old message; start again from the newest page.
      stickNext.current = true
      void qc.resetQueries({ queryKey: key, exact: true })
      return
    }
    el.scrollTo({
      top: el.scrollHeight,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    })
  }

  const edit = useMutation({
    mutationFn: ({ message, body }: { message: ChatMessage; body: string }) =>
      chatApi.editMessage(message.id, body),
    onSuccess: (message) => {
      applyUpdated(qc, workspace.id, message)
      onEditingChange(null)
    },
    meta: { errorNotice: "Couldn't save the message. Try again." },
  })
  const remove = useMutation({
    mutationFn: (message: ChatMessage) => chatApi.deleteMessage(message.id),
    onSuccess: (_, message) => {
      applyDeleted(qc, workspace.id, message.channelId, message.id)
      setDeleting(null)
    },
  })

  const removeFile = useMutation({
    mutationFn: ({ attachment }: { message: ChatMessage; attachment: ChatAttachment }) =>
      chatApi.deleteAttachment(attachment.id),
    onSuccess: (_, { message, attachment }) => {
      // As the socket will tell everyone: the message without it, or gone if nothing is left.
      const attachments = message.attachments.filter((a) => a.id !== attachment.id)
      if (attachments.length === 0 && !message.body.trim()) {
        applyDeleted(qc, workspace.id, message.channelId, message.id)
      } else applyUpdated(qc, workspace.id, { ...message, attachments })
      setRemovingFile(null)
    },
  })
  const pin = usePinMessage()

  const onSaveEdit = useCallback(
    (message: ChatMessage, body: string) => {
      if (body === message.body) onEditingChange(null)
      else edit.mutate({ message, body })
    },
    [edit.mutate, onEditingChange],
  )
  const onEdit = useCallback((id: string) => onEditingChange(id), [onEditingChange])
  const onEditDone = useCallback(() => onEditingChange(null), [onEditingChange])
  const onDelete = useCallback(
    (m: ChatMessage) => {
      remove.reset()
      setDeleting(m)
    },
    [remove.reset],
  )

  const onPin = useCallback(
    (message: ChatMessage, pinned: boolean) => pin.mutate({ message, pinned }),
    [pin.mutate],
  )
  const onRemoveFile = useCallback(
    (message: ChatMessage, attachment: ChatAttachment) => {
      removeFile.reset()
      setRemovingFile({ message, attachment })
    },
    [removeFile.reset],
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        role="log"
        aria-label={label}
        tabIndex={-1}
        onScroll={measure}
        className="min-h-0 flex-1 overflow-y-auto outline-none [overflow-anchor:none]"
      >
        <div ref={content} className="flex min-h-full flex-col justify-end pb-2">
          {win.hasOlder ? (
            <div className="py-3 text-center text-[11px] text-subtle-foreground">
              Loading earlier messages…
            </div>
          ) : (
            <div className="px-4 pt-6 pb-2 text-xs text-muted-foreground">
              This is the start of the conversation.
            </div>
          )}
          {items.map((item) => {
            if (item.kind === "day") {
              return (
                <div key={item.key} className="flex items-center gap-3 px-4 pt-4 pb-1">
                  <div className="h-px flex-1 bg-border/70" />
                  <span className="text-[11px] font-medium text-subtle-foreground">
                    {dayLabel(item.day)}
                  </span>
                  <div className="h-px flex-1 bg-border/70" />
                </div>
              )
            }
            if (item.kind === "new") {
              return (
                <div
                  key={item.key}
                  data-new-divider
                  className="flex items-center gap-2 px-4 pt-2 pb-1"
                >
                  <div className="h-px flex-1 bg-destructive/50" />
                  <span className="text-[11px] font-medium text-destructive-foreground">New</span>
                </div>
              )
            }
            const row = item.entry
            const own = row.authorId === me.id
            return (
              <MessageRow
                key={item.key}
                row={row}
                continued={item.continued}
                highlighted={row.seq !== null && row.seq === highlight}
                editing={row.kind === "sent" && editingId === row.id}
                canEdit={own}
                canDelete={own || canModerate}
                canPin={canPin}
                me={me}
                slug={workspace.slug}
                workspaceId={workspace.id}
                names={names}
                onEdit={onEdit}
                onEditDone={onEditDone}
                onSaveEdit={onSaveEdit}
                onDelete={onDelete}
                onPin={onPin}
                onRemoveFile={onRemoveFile}
                onRetry={retry}
                onDiscard={discardOutbox}
              />
            )
          })}
        </div>
      </div>
      {(showJump || unseen > 0) && (
        <button
          type="button"
          onClick={jumpToLatest}
          className={cn(
            "absolute bottom-3 left-1/2 inline-flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-popover px-3 text-xs font-medium shadow-lg transition-colors hover:bg-accent [&_svg]:size-3.5",
            "animate-in fade-in-0 duration-150",
          )}
        >
          {unseen > 0 ? "New messages" : "Jump to latest"}
          <ArrowDown aria-hidden />
        </button>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete message"
        description="It is removed for everyone in the conversation. This cannot be undone."
        confirmLabel="Delete"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
      <ConfirmDialog
        open={removingFile !== null}
        onOpenChange={(open) => !open && setRemovingFile(null)}
        title="Remove file"
        description={
          removingFile
            ? `${removingFile.attachment.name} is removed from the message for everyone.${
                removingFile.message.attachments.length === 1 && !removingFile.message.body.trim()
                  ? " The message has nothing else, so it is deleted too."
                  : ""
              } This cannot be undone.`
            : ""
        }
        confirmLabel="Remove"
        pending={removeFile.isPending}
        error={removeFile.error ? errorMessage(removeFile.error) : null}
        onConfirm={() => removingFile && removeFile.mutate(removingFile)}
      />
    </div>
  )
}
