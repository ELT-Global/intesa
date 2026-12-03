import type { InterviewRating } from "@intesa/api/schemas"
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query"
import type { InferResponseType } from "hono/client"
import { client, unwrap } from "./api"

export {
  EXPERIENCE_DIMENSIONS,
  type ExperienceDimension,
  INTERVIEW_BODY_MAX_LENGTH,
  INTERVIEW_CRITERIA,
  INTERVIEW_MAX_MINUTES,
  INTERVIEW_RATING_LABELS as RATING_LABELS,
  INTERVIEW_RATINGS,
  INTERVIEW_RUBRIC as RUBRIC,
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

export type { InterviewScoreKey as ScoreKey } from "@intesa/api/schemas"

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
