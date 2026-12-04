import { randomBytes } from "node:crypto"
import type { Selectable } from "kysely"
import { type Db, inTransaction, newId, now } from "../db"
import type { InterviewTable } from "../db/schema"
import { ApiError } from "../lib/errors"
import type { UserRef } from "../tasks/service"
import {
  type CreateInterviewInput,
  EXPERIENCE_DIMENSIONS,
  type ExperienceDimension,
  type InterviewKind,
  type InterviewRating,
  type PatchInterviewInput,
} from "./schemas"

export type InterviewScores = {
  theory: InterviewRating
  practical: InterviewRating
  communication: InterviewRating
}

/** Every dimension, null when not judged. */
export type InterviewExperience = Record<ExperienceDimension, InterviewRating | null>

type ExperienceColumn = `experience${Capitalize<ExperienceDimension>}`
const experienceColumn = (d: ExperienceDimension) =>
  `experience${d[0]?.toUpperCase()}${d.slice(1)}` as ExperienceColumn

// The columns to write for the dimensions given; those left out are untouched.
const experienceColumns = (experience: Partial<InterviewExperience> | undefined) =>
  Object.fromEntries(
    EXPERIENCE_DIMENSIONS.filter((d) => experience?.[d] !== undefined).map((d) => [
      experienceColumn(d),
      experience?.[d],
    ]),
  ) as Partial<Record<ExperienceColumn, InterviewRating | null>>

export type ResumeInfo = {
  name: string
  mimeType: string
  size: number
  updatedAt: string
  /**
   * A link that opens the resume without signing in, for people outside the workspace (HR,
   * hiring managers). Replacing the resume makes a new link; the old one stops working.
   */
  shareUrl: string
}

/** Where a resume's shareable link points: no session needed, only the token. */
export const sharedResumePath = (token: string) => `/api/shared/resumes/${token}`

/** An unguessable token for a resume's shareable link (192 random bits). */
export const newShareToken = () => randomBytes(24).toString("base64url")

export type InterviewSummary = {
  id: string
  workspaceId: string
  kind: InterviewKind
  candidateName: string
  candidateEmail: string
  position: string
  jobDescriptionUrl: string | null
  interviewer: UserRef
  heldAt: string
  durationMinutes: number
  scores: InterviewScores
  experience: InterviewExperience
  resume: ResumeInfo | null
  createdAt: string
  updatedAt: string
}

export type InterviewDetail = InterviewSummary & { body: string | null }

type Scope = { id: string } | { workspaceId: string }

// One query whatever the number of interviews: each with its interviewer and its resume's
// details (never its bytes). The most recent interview first.
async function loadInterviews(db: Db, publicUrl: string, scope: Scope): Promise<InterviewDetail[]> {
  let q = db
    .selectFrom("interviews")
    .innerJoin("users", "users.id", "interviews.interviewerId")
    .leftJoin("interviewResumes", "interviewResumes.interviewId", "interviews.id")
    .selectAll("interviews")
    .select([
      "users.name as interviewerName",
      "users.avatarUrl as interviewerAvatarUrl",
      "interviewResumes.name as resumeName",
      "interviewResumes.mimeType as resumeMimeType",
      "interviewResumes.size as resumeSize",
      "interviewResumes.updatedAt as resumeUpdatedAt",
      "interviewResumes.shareToken as resumeShareToken",
    ])
  q =
    "id" in scope
      ? q.where("interviews.id", "=", scope.id)
      : q.where("interviews.workspaceId", "=", scope.workspaceId)
  const rows = await q.orderBy("interviews.heldAt", "desc").orderBy("interviews.id").execute()
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspaceId,
    kind: r.kind,
    candidateName: r.candidateName,
    candidateEmail: r.candidateEmail,
    position: r.position,
    jobDescriptionUrl: r.jobDescriptionUrl,
    interviewer: {
      id: r.interviewerId,
      name: r.interviewerName,
      avatarUrl: r.interviewerAvatarUrl,
    },
    heldAt: r.heldAt,
    durationMinutes: r.durationMinutes,
    scores: {
      theory: r.theoryScore as InterviewRating,
      practical: r.practicalScore as InterviewRating,
      communication: r.communicationScore as InterviewRating,
    },
    experience: Object.fromEntries(
      EXPERIENCE_DIMENSIONS.map((d) => [d, r[experienceColumn(d)] as InterviewRating | null]),
    ) as InterviewExperience,
    resume:
      r.resumeName && r.resumeMimeType && r.resumeUpdatedAt && r.resumeShareToken
        ? {
            name: r.resumeName,
            mimeType: r.resumeMimeType,
            size: Number(r.resumeSize),
            updatedAt: r.resumeUpdatedAt,
            shareUrl: `${publicUrl}${sharedResumePath(r.resumeShareToken)}`,
          }
        : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    body: r.body,
  }))
}

export async function loadInterview(
  db: Db,
  publicUrl: string,
  id: string,
): Promise<InterviewDetail> {
  const [interview] = await loadInterviews(db, publicUrl, { id })
  if (!interview) throw new ApiError("NOT_FOUND", "Interview not found")
  return interview
}

/** The workspace's interviews; their notes only when asked for (exports), since they are long. */
export async function listInterviews(
  db: Db,
  publicUrl: string,
  workspaceId: string,
  opts: { body?: boolean } = {},
): Promise<(InterviewSummary & { body?: string | null })[]> {
  const interviews = await loadInterviews(db, publicUrl, { workspaceId })
  return opts.body ? interviews : interviews.map(({ body: _body, ...summary }) => summary)
}

// Authorization for interview-scoped routes (member of its workspace, else NOT_FOUND).
export async function requireInterview(
  db: Db,
  userId: string,
  interviewId: string,
): Promise<Selectable<InterviewTable>> {
  const row = await db
    .selectFrom("interviews")
    .innerJoin("workspaceMembers", (join) =>
      join
        .onRef("workspaceMembers.workspaceId", "=", "interviews.workspaceId")
        .on("workspaceMembers.userId", "=", userId),
    )
    .selectAll("interviews")
    .where("interviews.id", "=", interviewId)
    .executeTakeFirst()
  if (!row) throw new ApiError("NOT_FOUND", "Interview not found")
  return row
}

async function assertInterviewer(db: Db, workspaceId: string, userId: string) {
  const member = await db
    .selectFrom("workspaceMembers")
    .select("id")
    .where("workspaceId", "=", workspaceId)
    .where("userId", "=", userId)
    .executeTakeFirst()
  if (!member)
    throw new ApiError("VALIDATION_ERROR", "interviewerId: the interviewer must be a member")
}

export async function createInterview(
  db: Db,
  userId: string,
  workspaceId: string,
  input: CreateInterviewInput,
): Promise<string> {
  await assertInterviewer(db, workspaceId, input.interviewerId)
  const id = newId()
  const ts = now()
  await db
    .insertInto("interviews")
    .values({
      id,
      workspaceId,
      kind: input.kind,
      candidateName: input.candidateName,
      candidateEmail: input.candidateEmail,
      position: input.position,
      jobDescriptionUrl: input.jobDescriptionUrl ?? null,
      interviewerId: input.interviewerId,
      heldAt: input.heldAt,
      durationMinutes: input.durationMinutes,
      theoryScore: input.scores.theory,
      practicalScore: input.scores.practical,
      communicationScore: input.scores.communication,
      ...experienceColumns(input.experience),
      body: input.body || null,
      createdBy: userId,
      createdAt: ts,
      updatedAt: ts,
    })
    .execute()
  return id
}

export async function updateInterview(
  db: Db,
  interview: Selectable<InterviewTable>,
  { scores, experience, body, interviewerId, ...patch }: PatchInterviewInput,
) {
  // Someone who has since left may stay the interviewer; a new one must be a member.
  if (interviewerId !== undefined && interviewerId !== interview.interviewerId)
    await assertInterviewer(db, interview.workspaceId, interviewerId)
  await db
    .updateTable("interviews")
    .set({
      ...patch,
      ...(interviewerId !== undefined && { interviewerId }),
      ...(body !== undefined && { body: body || null }),
      ...(scores?.theory !== undefined && { theoryScore: scores.theory }),
      ...(scores?.practical !== undefined && { practicalScore: scores.practical }),
      ...(scores?.communication !== undefined && { communicationScore: scores.communication }),
      ...experienceColumns(experience),
      updatedAt: now(),
    })
    .where("id", "=", interview.id)
    .execute()
}

export function setResume(
  db: Db,
  interviewId: string,
  file: { name: string; mimeType: string; size: number; content: Buffer },
) {
  // A new resume gets a new shareable link, so links to the one it replaces stop working.
  const row = { ...file, updatedAt: now(), shareToken: newShareToken() }
  return inTransaction(db, async (trx) => {
    await trx
      .insertInto("interviewResumes")
      .values({ interviewId, ...row })
      .onConflict((oc) => oc.column("interviewId").doUpdateSet(row))
      .execute()
    await trx
      .updateTable("interviews")
      .set({ updatedAt: row.updatedAt })
      .where("id", "=", interviewId)
      .execute()
  })
}
