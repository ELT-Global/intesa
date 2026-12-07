import { Pencil, Pin, PinOff, Trash2 } from "lucide-react"
import { memo } from "react"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import type { ChatAttachment, ChatMessage, ChatUser } from "@/lib/chat/api"
import { toDisplay } from "@/lib/chat/mentions"
import type { OutboxEntry } from "@/lib/chat/outbox"
import { messageTime } from "@/lib/chat/timeline"
import { dateTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import { MessageAttachments } from "./attachments"
import { ChatMarkdown } from "./chat-markdown"
import { Composer } from "./composer"
import { Embeds } from "./embeds"

/** A sent message, or one of ours still on its way (see lib/chat/outbox). */
export type Row =
  | {
      kind: "sent"
      id: string
      seq: number
      authorId: string
      createdAt: string
      message: ChatMessage
    }
  | {
      kind: "pending"
      id: string
      seq: null
      authorId: string
      createdAt: string
      entry: OutboxEntry
    }

const NO_TASKS: ChatMessage["tasks"] = []

export const MessageRow = memo(function MessageRow({
  row,
  continued,
  highlighted,
  editing,
  canEdit,
  canDelete,
  canPin,
  me,
  slug,
  workspaceId,
  names,
  onEdit,
  onEditDone,
  onSaveEdit,
  onDelete,
  onPin,
  onRemoveFile,
  onRetry,
  onDiscard,
}: {
  row: Row
  /** Same author as the message above, shortly after: no avatar or name. */
  continued: boolean
  highlighted: boolean
  editing: boolean
  canEdit: boolean
  /** Also allows removing its files. */
  canDelete: boolean
  /** Anyone who can post in the conversation can pin. */
  canPin: boolean
  me: ChatUser
  slug: string
  workspaceId: string
  names: ReadonlyMap<string, string>
  onEdit: (messageId: string) => void
  onEditDone: () => void
  onSaveEdit: (message: ChatMessage, body: string) => void
  onDelete: (message: ChatMessage) => void
  onPin: (message: ChatMessage, pinned: boolean) => void
  onRemoveFile: (message: ChatMessage, attachment: ChatAttachment) => void
  onRetry: (clientId: string) => void
  onDiscard: (clientId: string) => void
}) {
  const author = row.kind === "sent" ? row.message.author : me
  const body = row.kind === "sent" ? row.message.body : row.entry.body
  const time = messageTime(row.createdAt)
  const pending = row.kind === "pending" ? row.entry : null
  const sent = row.kind === "sent" ? row.message : null
  const pinned = sent?.pinned ?? null
  const attachments = sent ? sent.attachments : (pending?.attachments ?? [])

  return (
    <article
      data-seq={row.seq ?? undefined}
      data-pinned={pinned ? "" : undefined}
      aria-label={`${author.name}, ${time}${pinned ? ", pinned" : ""}`}
      // Focusable by a tap (not by Tab), so touch screens reveal the actions of one message.
      tabIndex={-1}
      className={cn(
        "group relative flex gap-2.5 px-4 outline-none transition-colors duration-300",
        continued ? "py-0.5" : "pt-2 pb-0.5",
        highlighted
          ? "bg-warning/10"
          : pinned
            ? "bg-warning/[0.045] hover:bg-warning/[0.07] focus-within:bg-warning/[0.07]"
            : "hover:bg-muted/30 focus-within:bg-muted/30",
      )}
    >
      <div className="w-8 shrink-0">
        {continued ? (
          <time
            dateTime={row.createdAt}
            title={dateTime(row.createdAt)}
            // Wider than the avatar column; flex-end lets "12:33 PM" spill left instead of wrapping.
            className="flex justify-end whitespace-nowrap pt-0.5 text-[10px] leading-5 text-subtle-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          >
            {time}
          </time>
        ) : (
          <Avatar name={author.name} src={author.avatarUrl} size="lg" />
        )}
      </div>
      <div className={cn("min-w-0 flex-1", pending && "opacity-60")}>
        {pinned && (
          <div className="flex items-center gap-1 text-[11px] leading-4 text-subtle-foreground [&_svg]:size-3">
            <Pin aria-hidden className="text-warning-foreground" />
            <span className="truncate">{pinned.by ? `Pinned by ${pinned.by.name}` : "Pinned"}</span>
          </div>
        )}
        {!continued && (
          <div className="flex items-baseline gap-2">
            <span className="truncate text-[13px] font-medium">{author.name}</span>
            <time
              dateTime={row.createdAt}
              title={dateTime(row.createdAt)}
              className="shrink-0 text-[11px] text-subtle-foreground"
            >
              {time}
            </time>
          </div>
        )}
        {editing && row.kind === "sent" ? (
          <div className="py-1">
            <Composer
              label="Edit message"
              workspaceId={workspaceId}
              initial={toDisplay(row.message.body, (id) => names.get(id))}
              allowEmpty={row.message.attachments.length > 0}
              autoFocus
              onCancel={onEditDone}
              onSubmit={(next) => onSaveEdit(row.message, next)}
            />
            <p className="mt-1 text-[11px] text-subtle-foreground">
              Escape to cancel · Enter to save
            </p>
          </div>
        ) : (
          <>
            {/* A message of files alone has no text to show. */}
            {body.trim() && (
              <ChatMarkdown
                body={body}
                tasks={row.kind === "sent" ? row.message.tasks : NO_TASKS}
                slug={slug}
                meId={me.id}
                names={names}
              />
            )}
            {row.kind === "sent" && row.message.editedAt && (
              <span
                className="text-[11px] text-subtle-foreground"
                title={dateTime(row.message.editedAt)}
              >
                (edited)
              </span>
            )}
            <MessageAttachments
              attachments={attachments}
              onRemove={
                sent && canDelete ? (attachment) => onRemoveFile(sent, attachment) : undefined
              }
            />
            {row.kind === "sent" && <Embeds embeds={row.message.embeds} />}
          </>
        )}
      </div>
      {pending && <PendingStatus entry={pending} onRetry={onRetry} onDiscard={onDiscard} />}
      {row.kind === "sent" && !editing && (canEdit || canDelete || canPin) && (
        <div className="absolute -top-3 right-3 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-0.5 opacity-0 shadow-xs/5 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:group-focus-within:pointer-events-auto pointer-coarse:group-focus-within:opacity-100">
          {canPin && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={pinned ? "Unpin message" : "Pin message"}
              title={pinned ? "Unpin" : "Pin"}
              onClick={() => onPin(row.message, !pinned)}
            >
              {pinned ? <PinOff /> : <Pin />}
            </Button>
          )}
          {canEdit && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label="Edit message"
              title="Edit"
              onClick={() => onEdit(row.message.id)}
            >
              <Pencil />
            </Button>
          )}
          {canDelete && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label="Delete message"
              title="Delete"
              onClick={() => onDelete(row.message)}
            >
              <Trash2 />
            </Button>
          )}
        </div>
      )}
    </article>
  )
})

function PendingStatus({
  entry,
  onRetry,
  onDiscard,
}: {
  entry: OutboxEntry
  onRetry: (clientId: string) => void
  onDiscard: (clientId: string) => void
}) {
  if (entry.state === "sending") {
    return (
      <span className="sr-only" role="status">
        Sending
      </span>
    )
  }
  return (
    <div className="flex shrink-0 items-start gap-1 self-end pb-0.5 text-[11px]">
      <span className="text-destructive-foreground" role="status">
        {entry.state === "rejected" ? `Not sent: ${entry.error ?? "refused"}` : "Not sent"}
      </span>
      <span aria-hidden className="text-subtle-foreground">
        ·
      </span>
      {entry.state === "failed" && (
        <>
          <button
            type="button"
            onClick={() => onRetry(entry.clientId)}
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
          >
            Retry
          </button>
          <span aria-hidden className="text-subtle-foreground">
            ·
          </span>
        </>
      )}
      <button
        type="button"
        onClick={() => onDiscard(entry.clientId)}
        className="cursor-pointer text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        Discard
      </button>
    </div>
  )
}
