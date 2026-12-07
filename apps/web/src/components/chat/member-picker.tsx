import { useState } from "react"
import { Avatar } from "@/components/ui/avatar"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import type { Member } from "@/lib/api"

/** A filterable checklist of workspace members, for choosing who to add to a channel. */
export function MemberPicker({
  members,
  selected,
  onChange,
  label,
}: {
  members: readonly Member[]
  selected: ReadonlySet<string>
  onChange: (next: Set<string>) => void
  label: string
}) {
  const [filter, setFilter] = useState("")
  const q = filter.trim().toLowerCase()
  const shown = q
    ? members.filter((m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
    : members
  const toggle = (userId: string) => {
    const next = new Set(selected)
    if (next.has(userId)) next.delete(userId)
    else next.add(userId)
    onChange(next)
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        aria-label={`Filter ${label.toLowerCase()}`}
        placeholder="Filter people"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <fieldset className="max-h-52 overflow-y-auto rounded-lg border border-border/70 p-1">
        <legend className="sr-only">{label}</legend>
        {shown.length === 0 ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {members.length === 0 ? "Everyone is already here." : "No matching people."}
          </p>
        ) : (
          shown.map((m) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside renders the input
            <label
              key={m.userId}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] transition-colors hover:bg-accent/60"
            >
              <Checkbox checked={selected.has(m.userId)} onChange={() => toggle(m.userId)} />
              <Avatar name={m.name} src={m.avatarUrl} />
              <span className="truncate font-medium">{m.name}</span>
              <span className="ml-auto truncate text-xs text-muted-foreground">{m.email}</span>
            </label>
          ))
        )}
      </fieldset>
    </div>
  )
}
