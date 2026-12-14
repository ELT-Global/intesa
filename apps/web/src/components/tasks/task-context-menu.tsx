import { dayFromToday, type TaskStatus } from "@intesa/task-query"
import { useQuery } from "@tanstack/react-query"
import { useParams } from "@tanstack/react-router"
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react"
import { notify } from "@/components/mutation-error-notice"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog"
import { meQuery, projectQuery } from "@/lib/queries"
import { type TaskSummary, type UserRef, useDeleteTask, useUpdateTask } from "@/lib/tasks"
import {
  NO_PRIORITY,
  NO_SIZE,
  PriorityOptions,
  priorityFromValue,
  SizeOptions,
  StatusOptions,
  sizeFromValue,
} from "./properties"
import { SignoffPicker } from "./signoff-picker"
import { useTaskParam } from "./task-param"
import { useStatusChange } from "./use-status-change"

const PRIMARY = "[data-task-primary]"

type SignoffField = "testedBy" | "reviewedBy"
const SIGNOFF_LABEL: Record<SignoffField, { label: string; action: string; verb: string }> = {
  testedBy: { label: "Tested by", action: "Mark as tested", verb: "tested" },
  reviewedBy: { label: "Reviewed by", action: "Mark as reviewed", verb: "reviewed" },
}

/**
 * Right-click (or Shift+F10 / the Menu key on the focused card or row) quick actions for one
 * task. Mark the element that takes focus with `data-task-primary`. Only the trigger and a
 * closed dialog live on each card; everything else mounts when the menu is opened.
 */
export function TaskContextMenu({ task, children }: { task: TaskSummary; children: ReactNode }) {
  const [confirming, setConfirming] = useState(false)
  const [signing, setSigning] = useState<SignoffField | null>(null)
  const anchor = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const changeStatus = useStatusChange()

  // Radix opens on the contextmenu event, which browsers do not reliably send for the
  // keyboard. Only the card's own button counts, not pickers inside a row.
  function openFromKeyboard(e: KeyboardEvent<HTMLElement>) {
    const target = e.target as HTMLElement
    if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return
    // Stop the browser's own contextmenu event too, so a picker inside the row cannot open
    // the row menu and the primary element never opens two.
    e.preventDefault()
    if (e.repeat || !target.matches(PRIMARY)) return
    const box = target.getBoundingClientRect()
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 16,
        clientY: box.top + 16,
      }),
    )
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild ref={anchor} onKeyDown={openFromKeyboard}>
          {children}
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={`Actions for ${task.key}`}>
          <TaskMenuItems
            task={task}
            onStatus={(status) => {
              returnFocus.current = anchor.current?.querySelector<HTMLElement>(PRIMARY) ?? null
              changeStatus({ task, status, returnFocusRef: returnFocus })
            }}
            onDelete={() => {
              returnFocus.current = anchor.current?.querySelector<HTMLElement>(PRIMARY) ?? null
              setConfirming(true)
            }}
            onSignoff={(field) => {
              returnFocus.current = anchor.current?.querySelector<HTMLElement>(PRIMARY) ?? null
              setSigning(field)
            }}
          />
        </ContextMenuContent>
      </ContextMenu>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          title="Delete task?"
          description={`${task.key} and its subtasks will be permanently removed.`}
          returnFocusRef={returnFocus}
        >
          <ConfirmDelete task={task} onClose={() => setConfirming(false)} />
        </DialogContent>
      </Dialog>

      <Dialog open={signing !== null} onOpenChange={(open) => !open && setSigning(null)}>
        {signing && (
          <DialogContent
            title={SIGNOFF_LABEL[signing].action}
            description={`Who ${SIGNOFF_LABEL[signing].verb} ${task.key}?`}
            returnFocusRef={returnFocus}
          >
            <SignoffForm task={task} field={signing} onClose={() => setSigning(null)} />
          </DialogContent>
        )}
      </Dialog>
    </>
  )
}

function TaskMenuItems({
  task,
  onStatus,
  onDelete,
  onSignoff,
}: {
  task: TaskSummary
  onStatus: (status: TaskStatus) => void
  onDelete: () => void
  onSignoff: (field: SignoffField) => void
}) {
  const update = useUpdateTask()
  const me = useQuery(meQuery).data
  const { slug } = useParams({ strict: false })
  const { openTask } = useTaskParam()

  const patch = (p: Parameters<typeof update.mutate>[0]["patch"]) =>
    update.mutate({ taskId: task.id, projectId: task.projectId, patch: p })
  const assignedToMe = !!me && task.assignees.some((a) => a.id === me.id)

  function toggleMe() {
    if (!me) return
    const others = task.assignees.filter((a) => a.id !== me.id)
    const next = assignedToMe
      ? others
      : [...others, { id: me.id, name: me.name, avatarUrl: me.avatarUrl }]
    update.mutate({
      taskId: task.id,
      projectId: task.projectId,
      patch: { assigneeIds: next.map((a) => a.id) },
      view: { assignees: next },
    })
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text)
      notify(`Copied ${what}`)
    } catch {
      notify("Could not copy to the clipboard.", "error")
    }
  }

  return (
    <>
      <ContextMenuItem onSelect={() => openTask(task.id)}>Open</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger>Status</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuRadioGroup
            value={task.status}
            onValueChange={(v) => onStatus(v as TaskStatus)}
          >
            <StatusOptions Item={ContextMenuRadioItem} />
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSub>
        <ContextMenuSubTrigger>Priority</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuRadioGroup
            value={task.priority ?? NO_PRIORITY}
            onValueChange={(v) => patch({ priority: priorityFromValue(v) })}
          >
            <PriorityOptions Item={ContextMenuRadioItem} />
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSub>
        <ContextMenuSubTrigger>Size</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuRadioGroup
            value={task.size ?? NO_SIZE}
            onValueChange={(v) => patch({ size: sizeFromValue(v) })}
          >
            <SizeOptions Item={ContextMenuRadioItem} />
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      {me && (
        <ContextMenuItem onSelect={toggleMe}>
          {assignedToMe ? "Unassign me" : "Assign to me"}
        </ContextMenuItem>
      )}
      {/* Subtasks are never asked who signed them off. "Nobody" counts as not yet. */}
      {!task.parentTaskId && !task.testedBy && (
        <ContextMenuItem onSelect={() => onSignoff("testedBy")}>Mark as tested…</ContextMenuItem>
      )}
      {!task.parentTaskId && !task.reviewedBy && (
        <ContextMenuItem onSelect={() => onSignoff("reviewedBy")}>
          Mark as reviewed…
        </ContextMenuItem>
      )}
      <ContextMenuSub>
        <ContextMenuSubTrigger>Due date</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuItem onSelect={() => patch({ dueAt: dayFromToday(0) })}>
            Today
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => patch({ dueAt: dayFromToday(1) })}>
            Tomorrow
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => patch({ dueAt: dayFromToday(7) })}>
            Next week
          </ContextMenuItem>
          <ContextMenuItem disabled={!task.dueAt} onSelect={() => patch({ dueAt: null })}>
            Clear
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!slug}
        onSelect={() =>
          copy(
            `${window.location.origin}/w/${slug}/projects/${task.projectId}?task=${task.id}`,
            "link",
          )
        }
      >
        Copy link
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => copy(task.key, task.key)}>Copy ID</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem destructive onSelect={onDelete}>
        Delete…
      </ContextMenuItem>
    </>
  )
}

/** Who tested or reviewed the task, starting with the signed-in user. */
function SignoffForm({
  task,
  field,
  onClose,
}: {
  task: TaskSummary
  field: SignoffField
  onClose: () => void
}) {
  const update = useUpdateTask()
  const me = useQuery(meQuery).data
  const workspaceId = useQuery(projectQuery(task.projectId)).data?.workspaceId
  const [picked, setPicked] = useState<UserRef | null>()
  const value =
    picked !== undefined
      ? picked
      : me
        ? { id: me.id, name: me.name, avatarUrl: me.avatarUrl }
        : undefined
  const { label } = SIGNOFF_LABEL[field]

  function save() {
    if (value === undefined) return
    onClose()
    const id = value?.id ?? null
    update.mutate({
      taskId: task.id,
      projectId: task.projectId,
      patch: field === "testedBy" ? { testedById: id } : { reviewedById: id },
      view: { [field]: value },
    })
  }

  return (
    <>
      <form
        className="flex items-center justify-between gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <span className="text-[13px]">{label}</span>
        {workspaceId && (
          <SignoffPicker
            field
            label={label}
            workspaceId={workspaceId}
            value={value}
            onChange={setPicked}
          />
        )}
      </form>
      <DialogFooter>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" disabled={value === undefined} onClick={save}>
          Save
        </Button>
      </DialogFooter>
    </>
  )
}

function ConfirmDelete({ task, onClose }: { task: TaskSummary; onClose: () => void }) {
  const del = useDeleteTask()
  const { taskId, closeTask } = useTaskParam()
  return (
    <DialogFooter>
      <Button size="sm" onClick={onClose}>
        Cancel
      </Button>
      <Button
        variant="destructive"
        size="sm"
        onClick={() => {
          onClose()
          // The sheet would otherwise be left showing a task that no longer exists.
          if (taskId === task.id) closeTask()
          del.mutate({
            taskId: task.id,
            projectId: task.projectId,
            parentTaskId: task.parentTaskId,
          })
        }}
      >
        Delete
      </Button>
    </DialogFooter>
  )
}
