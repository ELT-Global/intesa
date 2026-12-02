import type { ExperienceDimension, InterviewCriterion, InterviewRating } from "@intesa/api/schemas"
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query"
import type { InferResponseType } from "hono/client"
import { client, unwrap } from "./api"

export {
  EXPERIENCE_DIMENSIONS,
  type ExperienceDimension,
  INTERVIEW_BODY_MAX_LENGTH,
  INTERVIEW_CRITERIA,
  INTERVIEW_MAX_MINUTES,
  INTERVIEW_RATINGS,
  type InterviewCriterion,
  type InterviewRating,
} from "@intesa/api/schemas"

const workspaceInterviews = client.api.workspaces[":workspaceId"].interviews
const interviewById = client.api.interviews[":interviewId"]

export type InterviewSummary = InferResponseType<
  typeof workspaceInterviews.$get
>["interviews"][number]
export type InterviewDetail = InferResponseType<(typeof interviewById)["$get"]>["interview"]
export type InterviewScores = InterviewSummary["scores"]
export type InterviewExperience = InterviewSummary["experience"]

/** Anything rated on the 4-point scale: a core criterion or an experience dimension. */
export type ScoreKey = InterviewCriterion | ExperienceDimension

export const interviewKeys = {
  list: (workspaceId: string) => ["workspaces", workspaceId, "interviews"] as const,
  detail: (interviewId: string) => ["interviews", interviewId] as const,
}

export const interviewsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: interviewKeys.list(workspaceId),
    queryFn: async () =>
      (await unwrap(workspaceInterviews.$get({ param: { workspaceId } }))).interviews,
  })

export const interviewQuery = (interviewId: string) =>
  queryOptions({
    queryKey: interviewKeys.detail(interviewId),
    queryFn: async () => (await unwrap(interviewById.$get({ param: { interviewId } }))).interview,
  })

/** Everything the interview form edits, in the shape the API takes. */
export type InterviewInput = {
  kind: "technical"
  candidateName: string
  candidateEmail: string
  position: string
  jobDescriptionUrl: string | null
  interviewerId: string
  heldAt: string
  durationMinutes: number
  scores: InterviewScores
  experience: InterviewExperience
  body: string | null
}

/** What to do with the resume when the form is saved. */
export type ResumeChange = { file: File } | "remove" | null

async function sendResume(interviewId: string, change: ResumeChange) {
  if (change === "remove")
    return (await unwrap(interviewById.resume.$delete({ param: { interviewId } }))).interview
  if (!change) return null
  const body = new FormData()
  body.set("file", change.file)
  const res = await unwrap(
    fetch(`/api/interviews/${encodeURIComponent(interviewId)}/resume`, { method: "PUT", body }),
  )
  return (res as { interview: InterviewDetail }).interview
}

/**
 * Creates the interview, or saves an existing one, then applies the resume change. The
 * interview is saved first, so a refused resume never loses what was typed.
 */
export function useSaveInterview(workspaceId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      input,
      resume,
    }: {
      id: string | null
      input: InterviewInput
      resume: ResumeChange
    }) => {
      const saved = id
        ? (await unwrap(interviewById.$patch({ param: { interviewId: id }, json: input })))
            .interview
        : (await unwrap(workspaceInterviews.$post({ param: { workspaceId }, json: input })))
            .interview
      qc.setQueryData(interviewKeys.detail(saved.id), saved)
      void qc.invalidateQueries({ queryKey: interviewKeys.list(workspaceId) })
      const withResume = await sendResume(saved.id, resume)
      if (withResume) qc.setQueryData(interviewKeys.detail(saved.id), withResume)
      return withResume ?? saved
    },
    onSettled: () => qc.invalidateQueries({ queryKey: interviewKeys.list(workspaceId) }),
  })
}

export function useDeleteInterview(workspaceId: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { errorNotice: "Could not delete the interview." },
    mutationFn: (interviewId: string) => unwrap(interviewById.$delete({ param: { interviewId } })),
    onSuccess: (_, interviewId) => {
      qc.removeQueries({ queryKey: interviewKeys.detail(interviewId) })
      return qc.invalidateQueries({ queryKey: interviewKeys.list(workspaceId) })
    },
  })
}

export const resumeUrl = (interviewId: string) =>
  `/api/interviews/${encodeURIComponent(interviewId)}/resume`

export const RESUME_ACCEPT = ".pdf,.doc,.docx,.odt"

// A 4-point scale with no neutral middle: 1-2 lean no, 3-4 lean yes.
export const RATING_LABELS: Record<InterviewRating, string> = {
  1: "Poor",
  2: "Fair",
  3: "Good",
  4: "Excellent",
}

type Scale = { label: string; focus: string; levels: Record<InterviewRating, string> }

/**
 * What each score is about and what each rating means for it, shown beside the scores and as
 * the rubric. Experience is judged by what the candidate has done, not by their years.
 */
export const RUBRIC: Record<ScoreKey, Scale> = {
  theory: {
    label: "Theory",
    focus: "Concepts, fundamentals and trade-offs.",
    levels: {
      1: "Misses core concepts, or holds wrong ones.",
      2: "Knows the basics; shaky on the why and the trade-offs.",
      3: "Solid grasp of the concepts and their trade-offs.",
      4: "Deep, precise understanding; reasons beyond the question.",
    },
  },
  practical: {
    label: "Practical",
    focus: "Solving the problem hands-on: code, debugging, testing.",
    levels: {
      1: "Could not reach a working solution.",
      2: "Reached a solution only with heavy hints, or with notable bugs.",
      3: "A working, reasonably clean solution with light hints.",
      4: "A clean, tested solution; handles edge cases unprompted.",
    },
  },
  communication: {
    label: "Communication",
    focus: "Explaining their thinking, listening and asking questions.",
    levels: {
      1: "Hard to follow; did not explain their thinking.",
      2: "Explained when asked; reasoning sometimes unclear.",
      3: "Clear, structured explanations; asked good questions.",
      4: "Exceptionally clear; adapts to the listener and invites discussion.",
    },
  },
  architecture: {
    label: "Architecture",
    focus: "Making technical decisions and shaping systems.",
    levels: {
      1: "Has followed others' decisions; can't explain the trade-offs.",
      2: "Has made local decisions within a component.",
      3: "Has designed systems and owned the trade-offs behind them.",
      4: "Has shaped architecture across teams; knows when and why to change it.",
    },
  },
  depth: {
    label: "Depth",
    focus: "Knowledge within their own domain.",
    levels: {
      1: "Surface familiarity with their own stack.",
      2: "Comfortable day to day; gaps past the common paths.",
      3: "Knows their domain well, including its internals.",
      4: "Expert; understands the why behind their tools, down the stack.",
    },
  },
  breadth: {
    label: "Breadth",
    focus: "Knowledge beyond their own domain.",
    levels: {
      1: "Knows little outside their own area.",
      2: "Some awareness of neighbouring areas.",
      3: "Works comfortably across several areas.",
      4: "Wide range; connects ideas across fields.",
    },
  },
  currency: {
    label: "Currency",
    focus: "How up to date they are.",
    levels: {
      1: "Out of touch with current tools and practice.",
      2: "Aware of recent changes, but hasn't used them.",
      3: "Keeps up, and has tried recent tools and practices.",
      4: "Ahead of the curve; judges new things on their merits.",
    },
  },
  passion: {
    label: "Passion",
    focus: "Interest in the craft beyond the job.",
    levels: {
      1: "Treats it purely as a job.",
      2: "Some interest outside work.",
      3: "Clear interest: side projects, reading, communities.",
      4: "Lives it: builds, writes, contributes, teaches.",
    },
  },
  ai: {
    label: "AI",
    focus: "How much they embrace and understand AI tools.",
    levels: {
      1: "Doesn't use AI tools, or dismisses them.",
      2: "Uses AI tools now and then, for simple tasks.",
      3: "Uses them routinely, and knows their limits.",
      4: "Deep fluency; shapes how they and others work with AI.",
    },
  },
  industry: {
    label: "Industry",
    focus: "Real-world work: at a company, shipping products people use.",
    levels: {
      1: "No professional or shipped work yet.",
      2: "Some professional work; little shipped to real users.",
      3: "Has shipped products that real people use.",
      4: "Has shipped and run products at scale, through their whole life.",
    },
  },
}

/** The mean of the ratings given, to one decimal; null while none is. */
export function averageScore(ratings: Record<string, InterviewRating | null>): number | null {
  const given = Object.values(ratings).filter((s): s is InterviewRating => s !== null)
  if (!given.length) return null
  return Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 10) / 10
}

/** "45m", "1h", "1h 30m". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`
}

/** An instant as the value of a datetime-local input, in the viewer's time zone. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Whether the candidate's name or email, the position or the interviewer's name contain `query`. */
export function interviewMatches(interview: InterviewSummary, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [
    interview.candidateName,
    interview.candidateEmail,
    interview.position,
    interview.interviewer.name,
  ].some((s) => s.toLowerCase().includes(q))
}
