import { useQuery } from "@tanstack/react-query"
import {
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Paperclip,
  Trash2,
  X,
} from "lucide-react"
import { type FormEvent, useId, useRef, useState } from "react"
import { MarkdownEditor } from "@/components/markdown-editor"
import { ConfirmDialog } from "@/components/members/confirm-dialog"
import { notify } from "@/components/mutation-error-notice"
import { ErrorState, errorMessage } from "@/components/page"
import { Skeleton } from "@/components/skeleton"
import { filterPeople, PersonOption, PickerPopover } from "@/components/tasks/picker-popover"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Field, FormError } from "@/components/ui/field"
import { Input, Label } from "@/components/ui/input"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { ApiError } from "@/lib/api"
import {
  EXPERIENCE_DIMENSIONS,
  INTERVIEW_BODY_MAX_LENGTH,
  INTERVIEW_CRITERIA,
  INTERVIEW_MAX_MINUTES,
  INTERVIEW_RATINGS,
  type InterviewCriterion,
  type InterviewDetail,
  type InterviewExperience,
  type InterviewRating,
  interviewQuery,
  interviewsQuery,
  RATING_LABELS,
  RESUME_ACCEPT,
  type ResumeChange,
  RUBRIC,
  resumeUrl,
  type ScoreKey,
  toLocalInput,
  useDeleteInterview,
  useSaveInterview,
} from "@/lib/interviews"
import { membersQuery, meQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { RatingInput } from "./score"

/** `"new"` opens an empty form; an id opens that interview to edit. */
export type InterviewTarget = "new" | string | null

/** Right-hand sheet (full screen on mobile) to record a new interview or edit one. */
export function InterviewSheet({
  workspaceId,
  target,
  onClose,
  onCreated,
}: {
  workspaceId: string
  target: InterviewTarget
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const editing = target !== null && target !== "new"
  const query = useQuery({
    ...interviewQuery(editing ? target : ""),
    enabled: editing,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  })
  const notFound = query.error instanceof ApiError && query.error.status === 404

  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLElement && e.target.matches("[data-keeps-escape]"))
            e.preventDefault()
        }}
        className={cn(
          "z-40 w-full overflow-hidden bg-background text-foreground",
          "md:w-[min(40rem,100vw)] md:border-l md:border-border md:shadow-2xl md:ring-1 md:ring-black/5",
        )}
      >
        <header className="flex min-h-12 items-center gap-2 border-b border-border px-4">
          <SheetTitle className="text-sm font-medium">
            {editing ? "Interview" : "New interview"}
          </SheetTitle>
          <span className="flex-1" />
          <SheetClose asChild>
            <Button variant="ghost" size="sm" icon aria-label="Close">
              <X />
            </Button>
          </SheetClose>
        </header>
        {!editing ? (
          target === "new" && (
            <InterviewForm
              workspaceId={workspaceId}
              interview={null}
              onSaved={onCreated}
              onDeleted={onClose}
            />
          )
        ) : query.data ? (
          <InterviewForm
            key={query.data.id}
            workspaceId={workspaceId}
            interview={query.data}
            onSaved={onClose}
            onDeleted={onClose}
          />
        ) : query.isPending ? (
          <div role="status" aria-label="Loading interview" className="flex flex-col gap-4 p-6">
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : notFound ? (
          <div className="flex flex-col items-start gap-3 p-6 text-sm text-muted-foreground">
            <p>This interview doesn't exist any more.</p>
            <Button size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </SheetContent>
    </Sheet>
  )
}

// Required to save, but empty until the interviewer picks them.
type DraftScores = Record<InterviewCriterion, InterviewRating | null>
const NO_SCORES: DraftScores = { theory: null, practical: null, communication: null }
const NOT_JUDGED = Object.fromEntries(
  EXPERIENCE_DIMENSIONS.map((d) => [d, null]),
) as InterviewExperience

const isLink = (value: string) => {
  try {
    return /^https?:$/.test(new URL(value).protocol)
  } catch {
    return false
  }
}
const DURATIONS = [30, 45, 60, 90]

// Now, to the quarter hour before.
const defaultHeldAt = () => {
  const d = new Date()
  d.setMinutes(Math.floor(d.getMinutes() / 15) * 15, 0, 0)
  return toLocalInput(d.toISOString())
}

function InterviewForm({
  workspaceId,
  interview,
  onSaved,
  onDeleted,
}: {
  workspaceId: string
  interview: InterviewDetail | null
  onSaved: (id: string) => void
  onDeleted: () => void
}) {
  const me = useQuery(meQuery).data
  const save = useSaveInterview(workspaceId)
  const remove = useDeleteInterview(workspaceId)
  const durationId = useId()
  const positionsId = useId()
  // Positions already interviewed for in this workspace, offered as suggestions.
  const positions = [
    ...new Set(useQuery(interviewsQuery(workspaceId)).data?.map((i) => i.position)),
  ].sort()
  const resumeInput = useRef<HTMLInputElement>(null)

  const [candidateName, setCandidateName] = useState(interview?.candidateName ?? "")
  const [candidateEmail, setCandidateEmail] = useState(interview?.candidateEmail ?? "")
  const [position, setPosition] = useState(interview?.position ?? "")
  const [jobDescriptionUrl, setJobDescriptionUrl] = useState(interview?.jobDescriptionUrl ?? "")
  const [interviewer, setInterviewer] = useState(
    interview?.interviewer ?? (me ? { id: me.id, name: me.name, avatarUrl: me.avatarUrl } : null),
  )
  const [heldAt, setHeldAt] = useState(interview ? toLocalInput(interview.heldAt) : defaultHeldAt())
  const [duration, setDuration] = useState(String(interview?.durationMinutes ?? 60))
  const [scores, setScores] = useState<DraftScores>(interview?.scores ?? NO_SCORES)
  const [experience, setExperience] = useState<InterviewExperience>(
    interview?.experience ?? NOT_JUDGED,
  )
  const [showMissing, setShowMissing] = useState(false)
  const [body, setBody] = useState(interview?.body ?? "")
  const [resume, setResume] = useState<ResumeChange>(null)
  const [confirming, setConfirming] = useState(false)
  const [invalid, setInvalid] = useState<string | null>(null)

  const shownResume =
    resume === "remove"
      ? null
      : resume
        ? { name: resume.file.name, url: null, shareUrl: null }
        : interview?.resume
          ? {
              name: interview.resume.name,
              url: resumeUrl(interview.id),
              shareUrl: interview.resume.shareUrl,
            }
          : null

  function submit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    const minutes = Number(duration)
    const at = new Date(heldAt)
    const link = jobDescriptionUrl.trim()
    if (link && !isLink(link))
      return setInvalid("The job description link must start with http:// or https://.")
    if (!interviewer) return setInvalid("Choose who took the interview.")
    if (!heldAt || Number.isNaN(at.getTime())) return setInvalid("Enter when the interview was.")
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > INTERVIEW_MAX_MINUTES)
      return setInvalid(`Enter how long it took, 1 to ${INTERVIEW_MAX_MINUTES} minutes.`)
    const { theory, practical, communication } = scores
    if (theory === null || practical === null || communication === null) {
      setShowMissing(true)
      return setInvalid("Score Theory, Practical and Communication; experience is optional.")
    }
    setInvalid(null)
    save.mutate(
      {
        id: interview?.id ?? null,
        input: {
          kind: "technical",
          candidateName: candidateName.trim(),
          candidateEmail: candidateEmail.trim(),
          position: position.trim(),
          jobDescriptionUrl: link || null,
          interviewerId: interviewer.id,
          heldAt: at.toISOString(),
          durationMinutes: minutes,
          scores: { theory, practical, communication },
          experience,
          body: body.trim() || null,
        },
        resume,
      },
      { onSuccess: (saved) => onSaved(saved.id) },
    )
  }

  return (
    <>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto">
          <div className="flex flex-col gap-7 p-6">
            <section aria-labelledby="interview-candidate" className="flex flex-col gap-3">
              <h2 id="interview-candidate" className="text-xs font-medium text-muted-foreground">
                Candidate
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Name"
                  required
                  maxLength={200}
                  autoComplete="off"
                  value={candidateName}
                  onChange={(e) => setCandidateName(e.target.value)}
                  autoFocus={!interview}
                />
                <Field
                  label="Email"
                  type="email"
                  required
                  autoComplete="off"
                  value={candidateEmail}
                  onChange={(e) => setCandidateEmail(e.target.value)}
                />
              </div>
              <ResumeField
                resume={shownResume}
                onPick={() => resumeInput.current?.click()}
                onRemove={() => setResume(interview?.resume ? "remove" : null)}
              />
              <input
                ref={resumeInput}
                type="file"
                accept={RESUME_ACCEPT}
                aria-label="Upload resume"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (file) setResume({ file })
                }}
              />
            </section>

            <section aria-labelledby="interview-details" className="flex flex-col gap-3">
              <h2 id="interview-details" className="text-xs font-medium text-muted-foreground">
                Interview
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Position"
                  required
                  maxLength={200}
                  autoComplete="off"
                  placeholder="e.g. Senior Backend Engineer"
                  list={positionsId}
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                />
                <datalist id={positionsId}>
                  {positions.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
                <Field
                  label="Job description"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://"
                  value={jobDescriptionUrl}
                  onChange={(e) => setJobDescriptionUrl(e.target.value)}
                  hint={
                    isLink(jobDescriptionUrl.trim()) ? (
                      <a
                        href={jobDescriptionUrl.trim()}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline"
                      >
                        <ExternalLink aria-hidden className="size-3" />
                        Open the job description
                      </a>
                    ) : (
                      "A link to the posting, optional."
                    )
                  }
                />
              </div>
              <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                <div className="flex flex-col gap-1.5">
                  <Label>Kind</Label>
                  <SegmentedControl
                    label="Kind"
                    value="technical"
                    onChange={() => {}}
                    segments={[{ value: "technical", label: "Technical" }]}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Interviewer</Label>
                  <InterviewerPicker
                    workspaceId={workspaceId}
                    value={interviewer}
                    onChange={setInterviewer}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="When"
                  type="datetime-local"
                  required
                  value={heldAt}
                  onChange={(e) => setHeldAt(e.target.value)}
                />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={durationId}>Duration (minutes)</Label>
                  <div className="flex items-center gap-1">
                    <Input
                      id={durationId}
                      type="number"
                      inputMode="numeric"
                      required
                      min={1}
                      max={INTERVIEW_MAX_MINUTES}
                      value={duration}
                      onChange={(e) => setDuration(e.target.value)}
                      className="w-20"
                    />
                    {DURATIONS.map((m) => (
                      <Button
                        key={m}
                        type="button"
                        variant={Number(duration) === m ? "secondary" : "ghost"}
                        size="xs"
                        aria-label={`${m} minutes`}
                        onClick={() => setDuration(String(m))}
                      >
                        {m}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <section aria-labelledby="interview-scores" className="flex flex-col gap-3">
              <h2 id="interview-scores" className="text-xs font-medium text-muted-foreground">
                Scores
              </h2>
              {INTERVIEW_CRITERIA.map((c) => (
                <RatingInput
                  key={c}
                  scoreKey={c}
                  required
                  invalid={showMissing && scores[c] === null}
                  value={scores[c]}
                  onChange={(score) => setScores((s) => ({ ...s, [c]: score }))}
                />
              ))}
            </section>

            <section aria-labelledby="interview-experience" className="flex flex-col gap-3">
              <div>
                <h2 id="interview-experience" className="text-xs font-medium text-muted-foreground">
                  Experience <span className="font-normal">(optional)</span>
                </h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Judged by what they have done, not by years. Leave out what did not come up.
                </p>
              </div>
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                {EXPERIENCE_DIMENSIONS.map((d) => (
                  <RatingInput
                    key={d}
                    scoreKey={d}
                    value={experience[d]}
                    onChange={(score) => setExperience((x) => ({ ...x, [d]: score }))}
                  />
                ))}
              </div>
              <Rubric />
            </section>

            <section aria-labelledby="interview-notes" className="flex flex-col gap-2">
              <h2 id="interview-notes" className="text-xs font-medium text-muted-foreground">
                Notes
              </h2>
              <MarkdownEditor
                label="Interview notes"
                placeholder="What was asked, how they did, and anything to follow up on."
                maxLength={INTERVIEW_BODY_MAX_LENGTH}
                value={body}
                onChange={setBody}
                keepsEscape={body !== (interview?.body ?? "")}
                className="min-h-40 rounded-lg border border-input px-2.5 py-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/24 dark:focus-within:ring-ring/48"
              />
            </section>
          </div>
        </div>
        <footer className="flex flex-col gap-2 border-t border-border px-4 py-3">
          <FormError message={invalid ?? (save.error && errorMessage(save.error))} />
          <div className="flex items-center gap-2">
            {interview && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  remove.reset()
                  setConfirming(true)
                }}
              >
                <Trash2 />
                Delete
              </Button>
            )}
            <span className="flex-1" />
            <SheetClose asChild>
              <Button type="button" size="sm">
                Cancel
              </Button>
            </SheetClose>
            <Button type="submit" variant="primary" size="sm" pending={save.isPending}>
              {interview ? "Save" : "Record interview"}
            </Button>
          </div>
        </footer>
      </form>
      {interview && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Delete this interview?"
          description={`${interview.candidateName}'s interview, its scores, notes and resume will be deleted. This cannot be undone.`}
          confirmLabel="Delete interview"
          pending={remove.isPending}
          error={remove.error ? errorMessage(remove.error) : null}
          onConfirm={() => remove.mutate(interview.id, { onSuccess: onDeleted })}
        />
      )}
    </>
  )
}

async function copyShareLink(url: string) {
  try {
    await navigator.clipboard.writeText(url)
    notify("Copied the resume's share link")
  } catch {
    notify("Could not copy to the clipboard.", "error")
  }
}

function ResumeField({
  resume,
  onPick,
  onRemove,
}: {
  resume: { name: string; url: string | null; shareUrl: string | null } | null
  onPick: () => void
  onRemove: () => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>Resume</Label>
      {resume ? (
        <div className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-sm">
          <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{resume.name}</span>
          {resume.url ? (
            <a
              href={resume.url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${resume.name}`}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Download className="size-4" />
            </a>
          ) : (
            <span className="text-xs text-muted-foreground">Uploads on save</span>
          )}
          {resume.shareUrl && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon
              aria-label="Copy share link"
              title="Copy a link that opens the resume without signing in"
              onClick={() => void copyShareLink(resume.shareUrl as string)}
            >
              <Link2 />
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onPick}>
            Replace
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon
            aria-label="Remove resume"
            onClick={onRemove}
          >
            <X />
          </Button>
        </div>
      ) : (
        <Button type="button" size="sm" className="self-start" onClick={onPick}>
          <Paperclip />
          Attach resume
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        PDF, Word or OpenDocument, up to 5 MB. Its share link opens it without signing in; replacing
        or removing the resume ends the link.
      </p>
    </div>
  )
}

type Person = { id: string; name: string; avatarUrl: string | null }

function InterviewerPicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string
  value: Person | null
  onChange: (person: Person) => void
}) {
  const members = useQuery(membersQuery(workspaceId)).data ?? []
  const [filter, setFilter] = useState("")
  return (
    <PickerPopover
      single
      label="Interviewer"
      placeholder="Filter people"
      empty="No matching people."
      filter={filter}
      onFilterChange={setFilter}
      onOpenChange={(open) => !open && setFilter("")}
      trigger={
        <Button type="button" aria-label="Change interviewer" className="justify-start">
          {value ? (
            <>
              <Avatar name={value.name} src={value.avatarUrl} />
              {value.name}
            </>
          ) : (
            "Choose interviewer"
          )}
          <ChevronDown className="text-muted-foreground" />
        </Button>
      }
      options={filterPeople(members, filter).map((m) => ({
        id: m.userId,
        label: `${m.name} ${m.email}`,
        selected: value?.id === m.userId,
        onSelect: () => onChange({ id: m.userId, name: m.name, avatarUrl: m.avatarUrl }),
        content: <PersonOption name={m.name} email={m.email} avatarUrl={m.avatarUrl} />,
      }))}
    />
  )
}

const RUBRIC_ROWS: ScoreKey[] = [...INTERVIEW_CRITERIA, ...EXPERIENCE_DIMENSIONS]

/** The whole rubric: what each rating means for each score. */
function Rubric() {
  return (
    <details className="group rounded-lg border border-border text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown
          aria-hidden
          className="size-3.5 -rotate-90 transition-transform group-open:rotate-0"
        />
        Rubric: a 4-point scale with no neutral middle
      </summary>
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-120 table-fixed border-collapse text-left text-[11px]">
          <thead>
            <tr>
              <th scope="col" className="w-24 px-3 py-2 font-medium text-muted-foreground" />
              {INTERVIEW_RATINGS.map((r) => (
                <th key={r} scope="col" className="px-2 py-2 font-medium whitespace-nowrap">
                  {r} · {RATING_LABELS[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RUBRIC_ROWS.map((c) => (
              <tr key={c} className="border-t border-border/70 align-top">
                <th scope="row" className="px-3 py-2 font-medium">
                  {RUBRIC[c].label}
                  {!(INTERVIEW_CRITERIA as readonly string[]).includes(c) && (
                    <span className="block font-normal text-muted-foreground">optional</span>
                  )}
                </th>
                {INTERVIEW_RATINGS.map((r) => (
                  <td key={r} className="px-2 py-2 text-muted-foreground">
                    {RUBRIC[c].levels[r]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
