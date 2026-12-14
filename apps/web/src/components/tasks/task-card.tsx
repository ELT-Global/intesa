import { ListChecks } from "lucide-react"
import { memo } from "react"
import { Avatar } from "@/components/ui/avatar"
import { Chip } from "@/components/ui/badge"
import type { TaskSummary } from "@/lib/tasks"
import { cn } from "@/lib/utils"
import { BlockerIndicator } from "./blocker-indicator"
import {
  CodeLocationChip,
  codeLocation,
  DueDateChip,
  inPullRequest,
  PriorityChip,
  PullRequestChip,
  SizeChip,
} from "./properties"
import { SignoffIndicator } from "./signoff-indicator"
import { TagDot } from "./tag-chip"
import { TaskKey } from "./task-key"
import { TaskTitle } from "./task-title"

export const TaskCard = memo(function TaskCard({
  task,
  onOpen,
  className,
  describedBy,
}: {
  task: TaskSummary
  onOpen?: (taskId: string) => void
  className?: string
  /** Id of an element that explains how to use the card. */
  describedBy?: string
}) {
  const inPr = inPullRequest(task)
  const location = codeLocation(task)
  const signedOff = Boolean(task.reviewedBy && task.testedBy)
  const hasMeta =
    inPr || location || task.priority || task.size || task.subtaskCount > 0 || task.dueAt
  return (
    <button
      type="button"
      onClick={() => onOpen?.(task.id)}
      className={cn(
        "group relative flex w-full cursor-pointer flex-col gap-2 rounded-lg border border-border bg-background p-3 text-left shadow-xs/5 transition-colors hover:bg-muted/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        signedOff && "border-success/40",
        className,
      )}
      data-signed-off={signedOff || undefined}
      aria-describedby={describedBy}
      data-task-primary
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1">
          <TaskKey>{task.key}</TaskKey>
          <BlockerIndicator task={task} onOpen={onOpen} />
          <SignoffIndicator task={task} />
        </span>
        {task.assignees.length > 0 && (
          <span className="flex -space-x-1">
            {task.assignees.slice(0, 3).map((a) => (
              <Avatar
                key={a.id}
                name={a.name}
                src={a.avatarUrl}
                labelled
                className="border-background"
              />
            ))}
          </span>
        )}
      </span>
      <span className="line-clamp-2 text-sm font-medium text-foreground">
        <TaskTitle title={task.title} />
      </span>
      {task.tags.length > 0 && (
        <span className="flex flex-wrap gap-1.5">
          {task.tags.map((t) => (
            <TagDot key={t.id} name={t.name} color={t.color} />
          ))}
        </span>
      )}
      {hasMeta && (
        <span className="flex flex-wrap items-center gap-1.5">
          {inPr && <PullRequestChip pullRequests={task.pullRequests} />}
          {location && <CodeLocationChip location={location} />}
          {task.priority && <PriorityChip priority={task.priority} />}
          {task.size && <SizeChip size={task.size} />}
          {task.subtaskCount > 0 && (
            <Chip>
              <ListChecks aria-hidden className="size-3" />
              {task.subtaskDoneCount}/{task.subtaskCount}
              <span className="sr-only"> subtasks done</span>
            </Chip>
          )}
          {task.dueAt && <DueDateChip dueAt={task.dueAt} status={task.status} />}
        </span>
      )}
    </button>
  )
})
