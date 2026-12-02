import { nextSort, orderBy, type Sort } from "@intesa/task-query"
import { useQuery, useSuspenseQuery } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { ExternalLink, FileText, Plus, Search } from "lucide-react"
import { useMemo, useState } from "react"
import { InterviewSheet } from "@/components/interviews/interview-sheet"
import { AverageScore, ScoreBadge } from "@/components/interviews/score"
import { EmptyState, ErrorState, PageTitle } from "@/components/page"
import { RowsSkeleton } from "@/components/skeleton"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Panel } from "@/components/ui/panel"
import {
  tableCell as cell,
  Dash,
  SortHeader,
  tableFirstCell,
  tableRow,
} from "@/components/ui/table"
import {
  averageScore,
  EXPERIENCE_DIMENSIONS,
  formatDuration,
  INTERVIEW_CRITERIA,
  type InterviewSummary,
  interviewMatches,
  interviewsQuery,
  RATING_LABELS,
  RUBRIC,
  resumeUrl,
} from "@/lib/interviews"
import { workspacesQuery } from "@/lib/queries"
import { dateTime, shortDate } from "@/lib/time"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/_app/w/$slug/interviews")({
  validateSearch: (search: Record<string, unknown>): { interview?: string } => ({
    interview:
      typeof search.interview === "string" && search.interview ? search.interview : undefined,
  }),
  staticData: { title: "Interviews", wide: true },
  head: () => ({ meta: [{ title: "Interviews · Intesa" }] }),
  component: InterviewsPage,
})

type SortKey = "candidate" | "position" | "interviewer" | "when" | "scores" | "experience"

const COLUMNS: { key: SortKey | "resume"; label: string }[] = [
  { key: "candidate", label: "Candidate" },
  { key: "position", label: "Position" },
  { key: "interviewer", label: "Interviewer" },
  { key: "when", label: "When" },
  // Theory, Practical and Communication, then their mean, which the column sorts by.
  { key: "scores", label: "Scores (T · P · C)" },
  { key: "experience", label: "Experience" },
  { key: "resume", label: "Resume" },
]

// Like the other tables, an interview with no experience judged sorts last whichever the
// direction.
const compareInterviews = (sort: Sort<SortKey>) =>
  orderBy((i: InterviewSummary) => {
    switch (sort.key) {
      case "candidate":
        return i.candidateName.toLowerCase()
      case "position":
        return i.position.toLowerCase()
      case "interviewer":
        return i.interviewer.name.toLowerCase()
      case "when":
        return i.heldAt
      case "scores":
        return averageScore(i.scores)
      case "experience":
        return averageScore(i.experience)
    }
  }, sort.dir)

function InterviewsPage() {
  const { slug } = Route.useParams()
  const { interview } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const { data: workspaces } = useSuspenseQuery(workspacesQuery)
  const workspace = workspaces.find((w) => w.slug === slug)
  const workspaceId = workspace?.id ?? ""
  const query = useQuery({ ...interviewsQuery(workspaceId), enabled: !!workspace })
  const interviews = query.data
  const [search, setSearch] = useState("")
  const [sort, setSort] = useState<Sort<SortKey> | null>(null)
  // Unsorted, the API's order: the most recent first.
  const rows = useMemo(() => {
    const matching = interviews?.filter((i) => interviewMatches(i, search))
    return sort ? matching?.sort(compareInterviews(sort)) : matching
  }, [interviews, search, sort])

  const open = (id: string | null) =>
    void navigate({
      search: (prev) => ({ ...prev, interview: id ?? undefined }),
      replace: id === null,
    })

  if (!workspace) return null

  return (
    <>
      <PageTitle
        title="Interviews."
        description="Technical interviews with candidates: who took them, how they scored, and their resumes."
        actions={
          <Button variant="primary" size="sm" onClick={() => open("new")}>
            <Plus />
            New interview
          </Button>
        }
      />
      {interviews && interviews.length > 0 && (
        <div className="mb-3 flex items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-80">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Search interviews"
              placeholder="Search candidates, positions and interviewers"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 pl-8 text-[13px] pointer-coarse:h-9"
            />
          </div>
        </div>
      )}
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !interviews || !rows ? (
        <RowsSkeleton />
      ) : interviews.length === 0 ? (
        <EmptyState
          title="No interviews yet."
          body="Record a technical interview to keep its scores, notes and the candidate's resume together."
        />
      ) : rows.length === 0 ? (
        <EmptyState title="No matching interviews." body="Try a different search, or clear it." />
      ) : (
        <Panel>
          {/* relative: keeps the cells' sr-only text inside this scroller */}
          <div className="relative overflow-x-auto">
            <table aria-label="Interviews" className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {COLUMNS.map((c, i) => (
                    <SortHeader
                      key={c.key}
                      label={c.label}
                      sortKey={c.key === "resume" ? undefined : c.key}
                      sort={sort}
                      onSort={(key) => setSort((s) => nextSort(s, key))}
                      first={i === 0}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <InterviewRow key={i.id} interview={i} onOpen={() => open(i.id)} />
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <InterviewSheet
        workspaceId={workspaceId}
        target={interview ?? null}
        onClose={() => open(null)}
        onCreated={(id) => open(id)}
      />
    </>
  )
}

function InterviewRow({
  interview: i,
  onOpen,
}: {
  interview: InterviewSummary
  onOpen: () => void
}) {
  return (
    <tr
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, a")) onOpen()
      }}
      className={tableRow}
    >
      <td className={cn(cell, tableFirstCell, "min-w-56")}>
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full cursor-pointer flex-col overflow-hidden text-left outline-none focus-visible:underline"
        >
          <span className="truncate font-medium text-foreground">{i.candidateName}</span>
          <span className="truncate text-[12px] text-muted-foreground">{i.candidateEmail}</span>
        </button>
      </td>
      <td className={cn(cell, "whitespace-nowrap")}>
        {i.jobDescriptionUrl ? (
          <a
            href={i.jobDescriptionUrl}
            target="_blank"
            rel="noreferrer"
            title="Open the job description"
            className="inline-flex max-w-56 items-center gap-1 rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="truncate">{i.position}</span>
            <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          </a>
        ) : (
          <span className="block max-w-56 truncate">{i.position}</span>
        )}
      </td>
      <td className={cn(cell, "whitespace-nowrap")}>
        <span className="flex items-center gap-2">
          <Avatar name={i.interviewer.name} src={i.interviewer.avatarUrl} />
          {i.interviewer.name}
        </span>
      </td>
      <td className={cn(cell, "whitespace-nowrap text-muted-foreground")}>
        <time dateTime={i.heldAt} title={dateTime(i.heldAt)}>
          {shortDate(i.heldAt)}
        </time>
        <span className="tabular-nums"> · {formatDuration(i.durationMinutes)}</span>
      </td>
      <td className={cn(cell, "whitespace-nowrap")}>
        <span className="flex items-center gap-1">
          {INTERVIEW_CRITERIA.map((c) => (
            <ScoreBadge key={c} score={i.scores[c]} scoreKey={c} compact />
          ))}
          <span className="ml-1.5">
            <AverageScore value={averageScore(i.scores)} />
          </span>
        </span>
      </td>
      <td className={cn(cell, "whitespace-nowrap")} title={experienceSummary(i)}>
        <AverageScore value={averageScore(i.experience)} />
      </td>
      <td className={cn(cell, "whitespace-nowrap")}>
        {i.resume ? (
          <a
            href={resumeUrl(i.id)}
            target="_blank"
            rel="noreferrer"
            title={i.resume.name}
            aria-label={`${i.candidateName}'s resume, ${i.resume.name}`}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FileText className="size-4" />
          </a>
        ) : (
          <Dash />
        )}
      </td>
    </tr>
  )
}

// Each judged dimension and its rating, for the Experience cell's tooltip.
function experienceSummary(i: InterviewSummary): string | undefined {
  const judged = EXPERIENCE_DIMENSIONS.flatMap((d) => {
    const rating = i.experience[d]
    return rating === null ? [] : [`${RUBRIC[d].label}: ${rating} ${RATING_LABELS[rating]}`]
  })
  return judged.length ? judged.join("\n") : undefined
}
