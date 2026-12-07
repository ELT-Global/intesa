import { CHAT_ATTACHMENT_ACCEPT, CHAT_MESSAGE_MAX } from "@intesa/api/schemas"
import { TASK_STATUSES, type TaskStatus } from "@intesa/task-query"
import { useQuery } from "@tanstack/react-query"
import { Paperclip, SendHorizontal, X } from "lucide-react"
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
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
import { membersQuery } from "@/lib/queries"
import { taskSearchQuery } from "@/lib/tasks"
import { cn } from "@/lib/utils"
import { UploadChips, useUploads } from "./composer-files"

/** Lets the conversation hand the composer files dropped anywhere on it. */
export type ComposerHandle = { addFiles: (files: readonly File[]) => void }

type Option =
  | { kind: "person"; id: string; name: string; email: string; avatarUrl: string | null }
  | { kind: "task"; id: string; key: string; title: string; status: string }

const MAX_HEIGHT = 240

const asStatus = (s: string): TaskStatus =>
  (TASK_STATUSES as readonly string[]).includes(s) ? (s as TaskStatus) : "todo"

/**
 * The message box: Markdown text that grows with its content, Enter to send and Shift+Enter
 * for a new line, with suggestions for people after "@" and tasks after "#". Picked people are
 * shown as @Name and sent as <@id>. With `channelId`, files can be attached (picked, pasted or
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
  useImperativeHandle(ref, () => ({ addFiles: files.add }), [files.add])
  const [caret, setCaret] = useState(text.length)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const pendingCaret = useRef<number | null>(null)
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

  // Grow with the content up to a limit, then scroll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures after every text change
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden"
    const at = pendingCaret.current
    if (at !== null) {
      pendingCaret.current = null
      el.setSelectionRange(at, at)
    }
  }, [text])

  const ready = files.ready
  useEffect(() => {
    if (draftKey && !editing) {
      writeDraft(draftKey, { text, mentions: [...mentions.current], attachments: ready })
    }
  }, [draftKey, editing, text, ready])

  useEffect(() => {
    if (!autoFocus) return
    const el = box.current
    el?.focus()
    // Editing starts at the end of the text.
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])

  function change(value: string, at: number) {
    setText(value)
    setCaret(at)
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
    pendingCaret.current = next.caret
    setText(next.text)
    setCaret(next.caret)
    setActive(0)
    // "@Grace Hopper " still reads as a query that matches her, so without this the list
    // would stay open and the next Enter would pick her again instead of sending.
    setDismissed(trigger.start)
  }

  function submit() {
    if (!canSend) return
    onSubmit(empty ? "" : wire.replace(/\s+$/, ""), editing ? [] : files.ready)
    if (!editing) {
      setText("")
      setCaret(0)
      setDismissed(null)
      mentions.current = new Map()
      files.sent()
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (!attach) return
    const pasted = pastedFiles(e.clipboardData, new Date())
    if (pasted.length === 0) return
    e.preventDefault()
    files.add(pasted)
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (options.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        const step = e.key === "ArrowDown" ? 1 : -1
        setActive((current + step + options.length) % options.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        accept(options[current])
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setDismissed(trigger?.start ?? null)
        return
      }
    }
    if (e.key === "Escape" && onCancel) {
      e.preventDefault()
      onCancel()
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      submit()
    } else if (e.key === "ArrowUp" && text === "" && onEditLast) {
      e.preventDefault()
      onEditLast()
    }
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
            // biome-ignore lint/a11y/useKeyWithClickEvents: the textarea handles the keys (listbox pattern)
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
          <textarea
            ref={box}
            rows={1}
            value={text}
            aria-label={label}
            placeholder={label}
            aria-autocomplete="list"
            aria-controls={options.length ? listId : undefined}
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            aria-invalid={tooLong > 0 || undefined}
            onChange={(e) => change(e.target.value, e.target.selectionStart)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setDismissed(trigger?.start ?? null)}
            onFocus={() => setDismissed(null)}
            className="min-h-7 flex-1 resize-none bg-transparent py-1 text-[13.5px] leading-5 outline-none placeholder:text-muted-foreground"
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
