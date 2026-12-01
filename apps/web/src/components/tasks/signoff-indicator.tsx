import { Check, CheckCheck } from "lucide-react"
import { Avatar } from "@/components/ui/avatar"
import type { TaskSummary, UserRef } from "@/lib/tasks"
import { CardHint } from "./card-hint"

function Signer({ label, user }: { label: string; user: UserRef }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-20 shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
      <Avatar name={user.name} src={user.avatarUrl} />
      <span className="min-w-0 truncate">{user.name}</span>
    </div>
  )
}

/**
 * A tick on a card whose task was reviewed, two once it was tested. Hovering or focusing it
 * names who did each.
 */
export function SignoffIndicator({ task }: { task: Pick<TaskSummary, "reviewedBy" | "testedBy"> }) {
  // "Nobody" (null) and unanswered (absent) both count as not signed off.
  const reviewer = task.reviewedBy ?? null
  const tester = task.testedBy ?? null
  if (!reviewer && !tester) return null
  const label = [reviewer && "Reviewed", tester && "Tested"].filter(Boolean).join(" and ")
  const Icon = tester ? CheckCheck : Check
  return (
    <CardHint
      label={label}
      icon={<Icon aria-hidden className="size-3.5" />}
      className="text-success-foreground"
    >
      <div className="flex flex-col gap-1.5">
        {reviewer && <Signer label="Reviewed by" user={reviewer} />}
        {tester && <Signer label="Tested by" user={tester} />}
      </div>
    </CardHint>
  )
}
