import type { TaskPriority, TaskSize, TaskStatus } from "@intesa/task-query"
import { useQuery } from "@tanstack/react-query"
import { X } from "lucide-react"
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react"
import { MarkdownEditor } from "@/components/markdown-editor"
import { Kbd } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FormError } from "@/components/ui/field"
import { ApiError } from "@/lib/api"
import { useHeldImages } from "@/lib/artifacts"
import { membersQuery, meQuery, projectQuery } from "@/lib/queries"
import type { Tag } from "@/lib/tags"
import {
  TASK_BODY_MAX_LENGTH,
  type TaskSummary,
  type UserRef,
  useCreateTask,
  useUpdateTask,
} from "@/lib/tasks"
import { AssigneePicker } from "./assignee-picker"
import { DuePicker, PriorityPicker, SizePicker, StatusPicker } from "./properties"
import { type SignoffAnswers, StatusChangeDialog } from "./status-change-dialog"
import { TagDot } from "./tag-chip"
import { TagPicker } from "./tag-picker"
import { newTaskAssigneeIds } from "./use-board-assignee-filter"

export function CreateTaskDialog({
  projectId,
  open,
  onOpenChange,
  defaultStatus,
  onCreated,
}: {
  projectId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultStatus?: TaskStatus
  onCreated?: (task: TaskSummary) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(40rem,calc(100vw-2rem))] p-0">
        <DialogHeader className="mb-0 flex-row items-start gap-2 px-5 pt-5">
          <div className="flex flex-1 flex-col gap-1">
            <DialogTitle>New task</DialogTitle>
            <DialogDescription className="sr-only">
              Describe the task. Only the title is required.
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button variant="ghost" size="sm" icon aria-label="Close">
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>
        <CreateTaskForm
          projectId={projectId}
          defaultStatus={defaultStatus}
          onDone={(task, keepOpen) => {
            if (!keepOpen) onOpenChange(false)
            onCreated?.(task)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

const isMac = () => {
  if (typeof navigator === "undefined") return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform
  return /mac/i.test(platform ?? navigator.userAgent)
}

// Mounted only while the dialog is open, so the form state resets on every open.
function CreateTaskForm({
  projectId,
  defaultStatus,
  onDone,
}: {
  projectId: string
  defaultStatus?: TaskStatus
  onDone: (task: TaskSummary, keepOpen: boolean) => void
}) {
  const workspaceId = useQuery(projectQuery(projectId)).data?.workspaceId
  const create = useCreateTask(projectId)
  const titleRef = useRef<HTMLInputElement>(null)
  const moreId = useId()
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [status, setStatus] = useState<TaskStatus>(defaultStatus ?? "todo")
  const [priority, setPriority] = useState<TaskPriority | null>(null)
  const [size, setSize] = useState<TaskSize | null>(null)
  const [dueAt, setDueAt] = useState<string | null>(null)
  // Ctrl+Enter in the date field commits the date and submits in one event; the form must see
  // the committed value, not the one from the render that registered the handler.
  const dueRef = useRef<string | null>(null)
  const changeDue = (next: string | null) => {
    dueRef.current = next
    setDueAt(next)
  }
  const [assignees, setAssignees] = useState<UserRef[]>([])
  // Pre-select the assignee implied by the board filter once the member list is known, unless the
  // person has already picked someone themselves.
  const members = useQuery({ ...membersQuery(workspaceId ?? ""), enabled: !!workspaceId }).data
  const meId = useQuery(meQuery).data?.id
  const assigneeSeeded = useRef(false)
  useEffect(() => {
    if (assigneeSeeded.current || !members || !meId) return
    assigneeSeeded.current = true
    const ids = newTaskAssigneeIds(projectId, meId, new Set(members.map((m) => m.userId)))
    setAssignees(
      members
        .filter((m) => ids.includes(m.userId))
        .map((m) => ({ id: m.userId, name: m.name, avatarUrl: m.avatarUrl })),
    )
  }, [members, meId, projectId])
  const [tags, setTags] = useState<Tag[]>([])
  const [createMore, setCreateMore] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  // A task created as Complete is asked who reviewed and tested it first.
  const [signingOff, setSigningOff] = useState(false)

  // Pasted images wait in the browser until the task exists to store them under.
  const images = useHeldImages()
  const update = useUpdateTask()
  const [attaching, setAttaching] = useState(false)
  const pending = create.isPending || attaching

  function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!title.trim() || pending) return
    if (status === "complete") setSigningOff(true)
    else void send()
  }

  async function send(signoff?: SignoffAnswers) {
    const text = body.trim()
    let task: TaskSummary
    try {
      // Created with the text alone, so it keeps that even when an image cannot be stored.
      task = await create.mutateAsync({
        title: title.trim(),
        status,
        body: images.without(text) || undefined,
        priority,
        size,
        dueAt: dueRef.current,
        assigneeIds: assignees.length ? assignees.map((a) => a.id) : undefined,
        tagIds: tags.length ? tags.map((t) => t.id) : undefined,
        ...(signoff && {
          reviewedById: signoff.reviewedBy?.id ?? null,
          testedById: signoff.testedBy?.id ?? null,
        }),
      })
    } catch {
      return // Shown below the form.
    }
    if (images.shows(text)) {
      setAttaching(true)
      try {
        const withImages = await images.upload(task.id, text)
        if (withImages !== images.without(text)) {
          await update
            .mutateAsync({ taskId: task.id, projectId, patch: { body: withImages } })
            .catch(() => {}) // Reported by the update itself.
        }
      } finally {
        setAttaching(false)
      }
    }
    if (createMore) {
      setTitle("")
      setBody("")
      images.clear()
      setCreated(task.key)
      titleRef.current?.focus()
    }
    onDone(task, createMore)
  }

  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter") return
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      return submit()
    }
    // Enter in the date field commits the date; it must not submit the whole form.
    if (e.target instanceof HTMLInputElement && e.target.type === "date") e.preventDefault()
  }

  return (
    <>
      <form onSubmit={submit} onKeyDown={onKeyDown} className="flex flex-col">
        <div className="flex flex-col gap-2 px-5 pt-4">
          <input
            ref={titleRef}
            aria-label="Title"
            placeholder="Task title"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
              setCreated(null)
            }}
            maxLength={200}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the composer exists to type a title
            autoFocus
            className="w-full bg-transparent text-xl font-semibold tracking-[-0.02em] outline-none placeholder:text-muted-foreground"
          />
          <MarkdownEditor
            label="Description"
            placeholder="Add a description."
            maxLength={TASK_BODY_MAX_LENGTH}
            className="max-h-64 min-h-[5.5rem] overflow-y-auto"
            value={body}
            onChange={(v) => {
              setBody(v)
              setCreated(null)
            }}
            uploadImage={images.hold}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1 px-4 py-3">
          <StatusPicker value={status} onChange={setStatus} />
          <PriorityPicker value={priority} onChange={setPriority} />
          <SizePicker value={size} onChange={setSize} />
          {workspaceId && (
            <AssigneePicker
              workspaceId={workspaceId}
              value={assignees}
              onChange={(next) => {
                assigneeSeeded.current = true
                setAssignees(next)
              }}
            />
          )}
          <DuePicker value={dueAt} status={status} onChange={changeDue} />
          {workspaceId && <TagPicker workspaceId={workspaceId} value={tags} onChange={setTags} />}
          {tags.map((t) => (
            <TagDot key={t.id} name={t.name} color={t.color} />
          ))}
        </div>
        <div className="px-5">
          <FormError
            message={
              create.error &&
              (create.error instanceof ApiError && create.error.status < 500
                ? create.error.message
                : "Could not create the task.")
            }
          />
        </div>
        <DialogFooter className="mt-0 items-center gap-3 border-t border-border px-5 py-3">
          <label
            htmlFor={moreId}
            className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
          >
            <Checkbox
              id={moreId}
              checked={createMore}
              onChange={(e) => setCreateMore(e.target.checked)}
            />
            Create more
          </label>
          <p role="status" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {created && `Created ${created}.`}
          </p>
          <Kbd aria-hidden>{isMac() ? "⌘↵" : "Ctrl ↵"}</Kbd>
          <Button type="submit" variant="primary" size="sm" pending={pending}>
            Create task
          </Button>
        </DialogFooter>
      </form>
      <StatusChangeDialog
        target={signingOff ? { projectId, label: "the new task", signoff: true } : null}
        onConfirm={({ signoff }) => {
          setSigningOff(false)
          void send(signoff)
        }}
        onCancel={() => setSigningOff(false)}
      />
    </>
  )
}
