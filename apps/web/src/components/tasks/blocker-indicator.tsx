import { Hourglass } from "lucide-react"
import type { TaskRef, TaskSummary } from "@/lib/tasks"
import { cn } from "@/lib/utils"
import { CardHint } from "./card-hint"
import { TaskKey } from "./task-key"

function RefList({
  label,
  refs,
  onOpen,
}: {
  label: string
  refs: TaskRef[]
  onOpen?: (taskId: string) => void
}) {
  if (refs.length === 0) return null
  return (
    <section aria-label={label} className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      <ul className="-mx-1.5 flex flex-col">
        {refs.map((r) => (
          <li
            key={r.id}
            className={cn(
              "text-sm",
              r.status === "complete" && "text-muted-foreground line-through",
            )}
          >
            <button
              type="button"
              disabled={!onOpen}
              onClick={() => onOpen?.(r.id)}
              className={cn(
                "flex w-full items-baseline gap-1.5 rounded px-1.5 py-0.5 text-left",
                "enabled:cursor-pointer enabled:hover:bg-muted focus-visible:outline-none focus-visible:bg-muted",
              )}
            >
              <TaskKey>{r.key}</TaskKey>
              <span className="min-w-0 truncate">{r.title}</span>
              {r.status === "complete" && <span className="sr-only"> (done)</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Hourglass on a card whose task blocks, or is blocked by, other tasks. Hovering or focusing it
 * lists them; clicking one opens it.
 */
export function BlockerIndicator({
  task,
  onOpen,
}: {
  task: Pick<TaskSummary, "blockedBy" | "blocks">
  onOpen?: (taskId: string) => void
}) {
  const { blockedBy, blocks } = task
  if (blockedBy.length === 0 && blocks.length === 0) return null
  const label = [blockedBy.length > 0 && "Blocked", blocks.length > 0 && "Blocking"]
    .filter(Boolean)
    .join(" and ")
  return (
    <CardHint
      label={label}
      icon={<Hourglass aria-hidden className="size-3.5" />}
      className={cn(blockedBy.length > 0 && "text-warning-foreground")}
    >
      <RefList label="Blocked by" refs={blockedBy} onOpen={onOpen} />
      <RefList label="Blocks" refs={blocks} onOpen={onOpen} />
    </CardHint>
  )
}
