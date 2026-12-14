import { applySuggestion, joinFilters, parseTerms, splitFilters, suggest } from "@intesa/task-query"
import { Search, X } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { isPlainShortcut, useShortcut } from "@/lib/shortcuts"
import type { TaskSummary } from "@/lib/tasks"
import { cn } from "@/lib/utils"

/**
 * A search icon that opens a query field with suggestions (see lib/task-search). Finished
 * `field:value` filters become chips in front of the field, which then holds only what is still
 * being typed; the query handed to `onChange` is the chips and the text together. The field stays
 * open while it holds a query, so a filtered list never looks unfiltered.
 */
export function TaskSearch({
  query,
  onChange,
  tasks,
}: {
  query: string
  onChange: (query: string) => void
  /** Where people and tag suggestions come from. */
  tasks: readonly TaskSummary[]
}) {
  const [open, setOpen] = useState(query !== "")
  const [parts, setParts] = useState(() => splitFilters(query))
  const [caret, setCaret] = useState(parts.rest.length)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(-1)
  const input = useRef<HTMLInputElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const listId = useId()
  const { filters, rest: draft } = parts

  // A query set from outside (cleared, say) replaces the chips and text.
  if (query !== joinFilters(filters, draft)) {
    const next = splitFilters(query)
    setParts(next)
    setCaret(next.rest.length)
  }

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  // F opens the field, or focuses it when it is already open.
  useShortcut(
    (e) => isPlainShortcut(e, "f"),
    () => {
      setOpen(true)
      input.current?.focus()
    },
  )

  // Put the caret where it belongs once React has written the new value.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after every text change
  useEffect(() => {
    const at = pendingCaret.current
    if (at === null || !input.current) return
    pendingCaret.current = null
    input.current.setSelectionRange(at, at)
  }, [draft])

  const found = suggest(draft, caret, tasks)
  const shown = focused && !dismissed ? found.suggestions : []
  const current = Math.min(active, shown.length - 1)
  const optionId = (i: number) => `${listId}-${i}`

  /** Takes new text for the field, lifting any filter it finished into a chip. */
  function update(text: string, at: number, kept: readonly string[] = filters) {
    const split = splitFilters(text, at)
    const next = { filters: [...kept, ...split.filters], rest: split.rest, caret: -1 }
    if (split.rest !== text) pendingCaret.current = split.caret
    setParts(next)
    setCaret(split.caret)
    setActive(-1)
    setDismissed(false)
    onChange(joinFilters(next.filters, next.rest))
  }

  function accept(i: number) {
    const s = shown[i]
    if (!s) return
    const next = applySuggestion(draft, found, s)
    pendingCaret.current = next.caret
    update(next.query, next.caret)
  }

  function remove(i: number) {
    update(
      draft,
      caret,
      filters.filter((_, j) => j !== i),
    )
    input.current?.focus()
  }

  function close() {
    onChange("")
    setOpen(false)
  }

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        icon
        aria-label="Search tasks"
        title="Search tasks (F)"
        aria-keyshortcuts="F"
        onClick={() => setOpen(true)}
      >
        <Search />
      </Button>
    )
  }

  return (
    <div className={cn("relative min-w-0 flex-1", filters.length ? "sm:max-w-120" : "sm:max-w-80")}>
      {/* Clicks on the padding and gaps land in the field. Keyboard users reach it directly. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            input.current?.focus()
          }
        }}
        className="flex min-h-7 w-full cursor-text flex-wrap items-center gap-1 rounded-lg border border-input bg-background py-0.5 pr-7 pl-7 shadow-xs/5 transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/24 pointer-coarse:min-h-9 dark:focus-within:ring-ring/48"
      >
        <Search
          aria-hidden
          className="pointer-events-none absolute top-3.5 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground pointer-coarse:top-4.5"
        />
        {filters.map((f, i) => (
          <FilterChip
            // Two chips can hold the same filter, so the position is part of the key.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={`${i}:${f}`}
            filter={f}
            onRemove={() => remove(i)}
          />
        ))}
        <input
          ref={input}
          role="combobox"
          aria-label="Search tasks"
          aria-expanded={shown.length > 0}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          autoComplete="off"
          spellCheck={false}
          value={draft}
          placeholder={filters.length ? "Add a filter or text" : "Search, or try priority:medium"}
          onChange={(e) =>
            update(e.target.value, e.target.selectionStart ?? e.target.value.length)
          }
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            const el = e.currentTarget
            if (e.key === "ArrowDown" && shown.length) {
              e.preventDefault()
              setActive((current + 1) % shown.length)
            } else if (e.key === "ArrowUp" && shown.length) {
              e.preventDefault()
              setActive((current - 1 + shown.length) % shown.length)
            } else if (e.key === "Enter" && current >= 0) {
              e.preventDefault()
              accept(current)
            } else if (e.key === "Tab" && shown.length && !e.shiftKey) {
              e.preventDefault()
              accept(Math.max(current, 0))
            } else if (
              e.key === "Backspace" &&
              filters.length &&
              el.selectionStart === 0 &&
              el.selectionEnd === 0
            ) {
              // Backspace at the start takes the last chip back into the field to edit.
              e.preventDefault()
              const last = filters[filters.length - 1] as string
              const text = draft.trim() ? `${last} ${draft}` : last
              pendingCaret.current = last.length
              update(text, last.length, filters.slice(0, -1))
            } else if (e.key === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              if (shown.length) setDismissed(true)
              else close()
            }
          }}
          className="h-6 min-w-24 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground pointer-coarse:h-8"
        />
      </div>
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={query ? "Clear search" : "Close search"}
        onClick={close}
        className="absolute top-3.5 right-0.5 -translate-y-1/2 pointer-coarse:top-4.5"
      >
        <X />
      </Button>
      <div
        id={listId}
        role="listbox"
        aria-label="Search suggestions"
        hidden={shown.length === 0}
        className="absolute top-full left-0 z-50 mt-1 w-full min-w-64 overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      >
        {shown.map((s, i) => (
          // Keyboard use goes through the input, so options are pointer targets only. Mouse down
          // is prevented so the input keeps focus and the list does not close before the click.
          // biome-ignore lint/a11y/useKeyWithClickEvents: see above
          <div
            key={s.insert}
            id={optionId(i)}
            role="option"
            tabIndex={-1}
            aria-selected={i === current}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => accept(i)}
            onMouseMove={() => setActive(i)}
            className={cn(
              "flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-[13px]",
              i === current && "bg-accent",
            )}
          >
            <span className={cn("font-medium", s.partial && "font-mono")}>{s.label}</span>
            {s.hint && <span className="truncate text-xs text-muted-foreground">{s.hint}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** One finished filter, such as `priority: medium`, with a button that removes it. */
function FilterChip({ filter, onRemove }: { filter: string; onRemove: () => void }) {
  const term = parseTerms(filter)[0]
  const field = term?.field ?? filter
  const value = (term?.rawValue ?? "").split(",").filter(Boolean).join(", ")
  const label = `${field}: ${term?.negated ? "not " : ""}${value}`
  return (
    <span
      title={filter}
      className="inline-flex h-5 max-w-full min-w-0 items-center gap-0.5 rounded-md border border-border/70 bg-muted pl-1.5 text-xs animate-in fade-in-0 zoom-in-95 pointer-coarse:h-7"
    >
      <span className="text-muted-foreground">{field}:</span>
      {term?.negated && <span className="text-destructive">not</span>}
      <span className="truncate font-medium">{value}</span>
      <button
        type="button"
        aria-label={`Remove filter ${label}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onRemove}
        className="ml-0.5 grid size-5 shrink-0 place-items-center rounded-r-md text-muted-foreground hover:bg-foreground/8 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-7"
      >
        <X className="size-3" />
      </button>
    </span>
  )
}
