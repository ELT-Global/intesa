import { CHAT_ATTACHMENT_ACCEPT, CHAT_MESSAGE_MAX } from "@intesa/api/schemas"
import type { MarkdownEditorHandle } from "@intesa/markdown-editor"
import { TASK_STATUSES, type TaskStatus } from "@intesa/task-query"
import { useQuery } from "@tanstack/react-query"
import { Paperclip, SendHorizontal, X } from "lucide-react"
import { type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from "react"
import { MarkdownEditor } from "@/components/markdown-editor"
import { StatusIcon } from "@/components/tasks/properties"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import type { ChatAttachment } from "@/lib/chat/api"
import { pastedFiles } from "@/lib/chat/attachments"
import { readDraft, writeDraft } from "@/lib/chat/drafts"
import {
  applyCompletion,
  type MentionMap,
  matchPeople,
  toWire,
  triggerAt,
} from "@/lib/chat/mentions"
import { preloadEditorWhenIdle } from "@/lib/preload-editor"
import { membersQuery } from "@/lib/queries"
import { taskSearchQuery } from "@/lib/tasks"
import { cn } from "@/lib/utils"
import { UploadChips, useUploads } from "./composer-files"

/**
 * Lets the conversation hand the composer files dropped anywhere on it, and move focus into the
 * box (caret at the end the first time, where it was after that).
 */
export type ComposerHandle = { addFiles: (files: readonly File[]) => void; focus: () => void }

type Option =
  | { kind: "person"; id: string; name: string; email: string; avatarUrl: string | null }
  | { kind: "task"; id: string; key: string; title: string; status: string }

// The box is live Markdown once the editor chunk is in; until then it is a plain textarea. Start
// fetching the chunk as soon as chat is on its way, so the box is normally live from the start.
preloadEditorWhenIdle()

const asStatus = (s: string): TaskStatus =>
  (TASK_STATUSES as readonly string[]).includes(s) ? (s as TaskStatus) : "todo"

/**
 * The message box: live Markdown that grows with its content. Enter sends, except in a code
 * block or a list (where it adds a line, and an empty item ends the list); Shift+Enter always
 * adds a line. "@" suggests people and "#" tasks; picked people are shown as @Name chips and
 * sent as <@id>. With `channelId`, files can be attached (picked, pasted or
 * dropped on the conversation); they upload at once and the message can go once they are up.
 * Also used, with `initial`, to edit a sent message.
 */
export function Composer({
  label,
  workspaceId,
  channelId,
  draftKey,
  initial,
  allowEmpty,
  onSubmit,
  onCancel,
  onTyping,
  onEditLast,
  autoFocus,
  ref,
}: {
  /** Accessible name and placeholder, e.g. "Message #general". */
  label: string
  workspaceId: string
  /** The conversation files are uploaded to; without it nothing can be attached. */
  channelId?: string
  /** Keeps unsent text (and uploaded files) per conversation, in localStorage, under this key. */
  draftKey?: string
  /** Editing: the message's text with mentions shown as names. */
  initial?: { text: string; mentions: MentionMap }
  /** Editing a message with files: its text may be removed. */
  allowEmpty?: boolean
  onSubmit: (body: string, attachments: ChatAttachment[]) => void
  /** Editing: Escape or Cancel. */
  onCancel?: () => void
  onTyping?: () => void
  /** Up arrow in an empty box: edit your last message. */
  onEditLast?: () => void
  autoFocus?: boolean
  ref?: Ref<ComposerHandle>
}) {
  const editing = initial !== undefined
  const [draft] = useState(() => (draftKey && !editing ? readDraft(draftKey) : null))
  const [text, setText] = useState(() => initial?.text ?? draft?.text ?? "")
  const mentions = useRef<MentionMap>(new Map(initial?.mentions ?? draft?.mentions ?? []))
  const attach = channelId !== undefined && !editing
  const files = useUploads(attach ? channelId : undefined, draft?.attachments ?? [])
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<MarkdownEditorHandle>(null)
  useImperativeHandle(ref, () => ({ addFiles: files.add, focus: () => box.current?.focus() }), [
    files.add,
  ])
  const [caret, setCaret] = useState(text.length)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const listId = useId()

  const members = useQuery(membersQuery(workspaceId)).data ?? []
  const trigger = triggerAt(text, caret)
  const open = trigger !== null && trigger.start !== dismissed
  const taskQuery = open && trigger.kind === "task" ? trigger.query : ""
  const foundTasks = useQuery({
    ...taskSearchQuery(workspaceId, taskQuery),
    enabled: taskQuery.length > 0,
  }).data

  let options: Option[] = []
  if (open && trigger.kind === "mention") {
    options = matchPeople(members, trigger.query).map((m) => ({
      kind: "person",
      id: m.userId,
      name: m.name,
      email: m.email,
      avatarUrl: m.avatarUrl,
    }))
  } else if (open && trigger.kind === "task") {
    options = (foundTasks ?? []).slice(0, 8).map((t) => ({ kind: "task", ...t }))
  }
  const current = options.length ? Math.min(active, options.length - 1) : -1
  const optionId = (i: number) => `${listId}-${i}`

  const wire = toWire(text, mentions.current)
  const tooLong = wire.length - CHAT_MESSAGE_MAX
  const empty = wire.trim().length === 0
  // Text or a file to send, nothing still uploading, and not too long.
  const blocked = files.uploading || tooLong > 0
  const canSend = editing
    ? (!empty || !!allowEmpty) && tooLong <= 0
    : (!empty || files.ready.length > 0) && !blocked

  const ready = files.ready
  useEffect(() => {
    if (draftKey && !editing) {
      writeDraft(draftKey, { text, mentions: [...mentions.current], attachments: ready })
    }
  }, [draftKey, editing, text, ready])

  function change(value: string) {
    setText(value)
    setActive(0)
    if (value.trim() && !editing) onTyping?.()
  }

  function accept(option: Option | undefined) {
    if (!option || !trigger) return
    let insert: string
    if (option.kind === "person") {
      insert = `@${option.name}`
      mentions.current.set(option.name, option.id)
    } else {
      insert = option.key
    }
    const next = applyCompletion(text, trigger, caret, insert)
    // Reported back through onChange and onSelectionChange, like typing.
    box.current?.setText(next.text, next.caret)
    setActive(0)
    // "@Grace Hopper " still reads as a query that matches her, so without this the list
    // would stay open and the next Enter would pick her again instead of sending.
    setDismissed(trigger.start)
  }

  function submit() {
    if (!canSend) return
    onSubmit(empty ? "" : wire.replace(/\s+$/, ""), editing ? [] : files.ready)
    if (!editing) {
      box.current?.setText("")
      setText("")
      setCaret(0)
      setDismissed(null)
      mentions.current = new Map()
      files.sent()
    }
  }

  // Pasted files (a screenshot, a copied file) become attachments, never text in the box.
  function onPaste(e: ClipboardEvent): boolean {
    if (!attach || !e.clipboardData) return false
    const pasted = pastedFiles(e.clipboardData, new Date())
    if (pasted.length === 0) return false
    files.add(pasted)
    return true
  }

  // Seen before the editor's own keys; true takes the key. Enter to send is the editor's
  // (onSubmit), since it knows when Enter belongs to a code block or a list instead.
  function onKey(e: KeyboardEvent): boolean {
    if (options.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const step = e.key === "ArrowDown" ? 1 : -1
        setActive((current + step + options.length) % options.length)
        return true
      }
      if (e.key === "Enter" || e.key === "Tab") {
        accept(options[current])
        return true
      }
      if (e.key === "Escape") {
        setDismissed(trigger?.start ?? null)
        return true
      }
    }
    if (e.key === "Escape" && onCancel) {
      onCancel()
      return true
    }
    if (e.key === "ArrowUp" && text === "" && onEditLast) {
      onEditLast()
      return true
    }
    return false
  }

  return (
    <div className="relative">
      {options.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label={trigger?.kind === "task" ? "Tasks" : "People"}
          className="absolute bottom-full left-0 z-30 mb-1.5 max-h-72 w-[min(22rem,100%)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the message box handles the keys (listbox pattern)
            <div
              key={o.id}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === current}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => accept(o)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px]",
                i === current && "bg-accent",
              )}
            >
              {o.kind === "person" ? (
                <>
                  <Avatar name={o.name} src={o.avatarUrl} />
                  <span className="truncate font-medium">{o.name}</span>
                  <span className="ml-auto truncate text-xs text-muted-foreground">{o.email}</span>
                </>
              ) : (
                <>
                  <StatusIcon status={asStatus(o.status)} className="size-3.5" />
                  <span className="font-mono text-[11px] text-subtle-foreground">{o.key}</span>
                  <span className="min-w-0 truncate">{o.title}</span>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      <div
        className={cn(
          "flex flex-col gap-1 rounded-xl border border-input bg-background p-1.5 shadow-xs/5 transition-shadow",
          "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/24 dark:focus-within:ring-ring/48",
          tooLong > 0 && "border-destructive/36",
        )}
      >
        {attach && (
          <UploadChips uploads={files.uploads} onRetry={files.retry} onRemove={files.remove} />
        )}
        <div className={cn("flex items-end gap-1.5", !attach && "pl-1.5")}>
          {attach && (
            <>
              <Button
                variant="ghost"
                size="sm"
                icon
                aria-label="Attach files"
                title="Attach files"
                onClick={() => picker.current?.click()}
              >
                <Paperclip />
              </Button>
              <input
                ref={picker}
                type="file"
                multiple
                accept={CHAT_ATTACHMENT_ACCEPT}
                hidden
                tabIndex={-1}
                onChange={(e) => {
                  files.add([...(e.target.files ?? [])])
                  // Picking the same file again still fires a change.
                  e.target.value = ""
                }}
              />
            </>
          )}
          <MarkdownEditor
            ref={box}
            variant="chat"
            className="min-w-0 flex-1"
            value={text}
            onChange={change}
            onSelectionChange={setCaret}
            label={label}
            placeholder={label}
            autoFocus={autoFocus}
            onKey={onKey}
            onSubmit={submit}
            onPaste={onPaste}
            contentAttributes={{
              "aria-autocomplete": "list",
              "aria-controls": options.length ? listId : undefined,
              "aria-activedescendant": current >= 0 ? optionId(current) : undefined,
              "aria-invalid": tooLong > 0 ? "true" : undefined,
            }}
            highlights={{ mentions: [...mentions.current.keys()], tasks: true }}
            onBlur={() => setDismissed(trigger?.start ?? null)}
            onFocus={() => setDismissed(null)}
          />
          {editing ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="xs" onClick={onCancel}>
                Cancel
              </Button>
              <Button variant="primary" size="xs" disabled={!canSend} onClick={submit}>
                Save
              </Button>
            </div>
          ) : (
            <Button
              variant="primary"
              size="sm"
              icon
              aria-label="Send"
              title={files.uploading ? "Wait for the files to finish uploading" : "Send (Enter)"}
              disabled={!canSend}
              onClick={submit}
            >
              <SendHorizontal />
            </Button>
          )}
        </div>
      </div>
      {attach && (
        <p aria-live="polite" className="sr-only">
          {files.uploading ? "Uploading files. Send once they finish." : ""}
        </p>
      )}
      {files.errors.length > 0 && (
        <div role="alert" className="mt-1 flex items-start gap-1 px-1">
          <ul className="min-w-0 flex-1 text-xs text-destructive-foreground">
            {files.errors.map((error, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: messages may repeat; the list is replaced, not edited
              <li key={i}>{error}</li>
            ))}
          </ul>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label="Dismiss file errors"
            onClick={files.clearErrors}
          >
            <X />
          </Button>
        </div>
      )}
      {tooLong > 0 && (
        <p role="alert" className="mt-1 text-xs text-destructive-foreground">
          Too long by {tooLong.toLocaleString()} characters.
        </p>
      )}
    </div>
  )
}
