import { useId } from "react"
import { Chip } from "@/components/ui/badge"
import {
  INTERVIEW_RATINGS,
  type InterviewRating,
  RATING_LABELS,
  RUBRIC,
  type ScoreKey,
} from "@/lib/interviews"
import { cn } from "@/lib/utils"

// Two shades each side of the missing middle: red and amber lean no, green leans yes.
const TONES: Record<InterviewRating, string> = {
  1: "bg-destructive/10 text-destructive-foreground",
  2: "bg-warning/10 text-warning-foreground",
  3: "bg-success/10 text-success-foreground",
  4: "bg-success/20 text-success-foreground",
}

/**
 * A score as "3 Good", tinted by how it leans; a dash when not scored. Compact shows the
 * number alone, with its label for assistive tech and on hover.
 */
export function ScoreBadge({
  score,
  scoreKey,
  compact,
  className,
}: {
  score: InterviewRating | null
  scoreKey?: ScoreKey
  compact?: boolean
  className?: string
}) {
  if (score === null) return <span className="text-muted-foreground">—</span>
  return (
    <Chip
      title={
        scoreKey
          ? `${RUBRIC[scoreKey].label}: ${score} ${RATING_LABELS[score]}. ${RUBRIC[scoreKey].levels[score]}`
          : undefined
      }
      className={cn("shrink-0 gap-1.5 border-transparent font-medium", TONES[score], className)}
    >
      {compact && scoreKey && <span className="sr-only">{RUBRIC[scoreKey].label}</span>}
      <span className="font-mono tabular-nums">{score}</span>
      <span className={cn(compact && "sr-only")}>{RATING_LABELS[score]}</span>
    </Chip>
  )
}

/** The mean of the given scores, out of 4. */
export function AverageScore({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">—</span>
  const tone = value >= 3 ? TONES[3] : value >= 2 ? TONES[2] : TONES[1]
  return (
    <span className={cn("rounded px-1.5 py-0.5 font-mono text-[12px] tabular-nums", tone)}>
      {value.toFixed(1)}
      <span className="opacity-60">/4</span>
    </span>
  )
}

/**
 * One score as a radio group of the four ratings, with what the chosen rating means under it.
 * Choosing the current rating again clears an optional score.
 */
export function RatingInput({
  scoreKey,
  value,
  onChange,
  required,
  invalid,
}: {
  scoreKey: ScoreKey
  value: InterviewRating | null
  onChange: (value: InterviewRating | null) => void
  required?: boolean
  /** Set once a save was refused for this score missing. */
  invalid?: boolean
}) {
  const id = useId()
  const rubric = RUBRIC[scoreKey]
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span id={`${id}-label`} className="text-xs font-medium">
          {rubric.label}
        </span>
        <span className="truncate text-[11px] text-muted-foreground">{rubric.focus}</span>
      </div>
      <div
        role="radiogroup"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-meaning`}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        className="grid grid-cols-4 gap-1 rounded-lg border border-border/80 bg-background p-0.5 aria-invalid:border-destructive/36 aria-invalid:ring-2 aria-invalid:ring-destructive/16"
      >
        {INTERVIEW_RATINGS.map((rating) => {
          const checked = value === rating
          return (
            // biome-ignore lint/a11y/useSemanticElements: styled buttons acting as radios
            <button
              key={rating}
              type="button"
              role="radio"
              aria-checked={checked}
              title={rubric.levels[rating]}
              onClick={() => onChange(checked && !required ? null : rating)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
                if (!step) return
                e.preventDefault()
                const next = Math.min(4, Math.max(1, (value ?? (step > 0 ? 0 : 5)) + step))
                onChange(next as InterviewRating)
                const group = e.currentTarget.parentElement
                ;(group?.children[next - 1] as HTMLElement | undefined)?.focus()
              }}
              tabIndex={checked || (value === null && rating === 1) ? 0 : -1}
              className={cn(
                "touch-target flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                checked
                  ? TONES[rating]
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <span className="font-mono tabular-nums">{rating}</span>
              {RATING_LABELS[rating]}
            </button>
          )
        })}
      </div>
      <p
        id={`${id}-meaning`}
        className={cn(
          "min-h-4 text-[11px] text-muted-foreground",
          invalid && value === null && "text-destructive-foreground",
        )}
      >
        {value !== null ? rubric.levels[value] : required ? "Required." : "Not judged."}
      </p>
    </div>
  )
}
