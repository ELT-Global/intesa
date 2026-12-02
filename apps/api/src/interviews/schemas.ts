import { z } from "zod"

// Only technical interviews for now; the kind decides which scores an interview takes.
export const INTERVIEW_KINDS = ["technical"] as const
export type InterviewKind = (typeof INTERVIEW_KINDS)[number]

// What a technical interview is scored on, each on the rating scale below. All three are
// required.
export const INTERVIEW_CRITERIA = ["theory", "practical", "communication"] as const
export type InterviewCriterion = (typeof INTERVIEW_CRITERIA)[number]

// The candidate's experience, judged by what they have done rather than years, on the same
// scale. Each is optional.
export const EXPERIENCE_DIMENSIONS = [
  "architecture",
  "depth",
  "breadth",
  "currency",
  "passion",
  "ai",
  "industry",
] as const
export type ExperienceDimension = (typeof EXPERIENCE_DIMENSIONS)[number]

// A 4-point scale with no neutral middle, so every score leans one way.
export const INTERVIEW_RATINGS = [1, 2, 3, 4] as const
export type InterviewRating = (typeof INTERVIEW_RATINGS)[number]

export const INTERVIEW_BODY_MAX_LENGTH = 20000
// Long enough for a full day of panels; anything longer is a typo.
export const INTERVIEW_MAX_MINUTES = 600

const rating = z
  .number()
  .int()
  .min(1)
  .max(4)
  .transform((n) => n as InterviewRating)

const scores = z.strictObject({ theory: rating, practical: rating, communication: rating })

// A dimension not judged is null or left out.
const experience = z.strictObject(
  Object.fromEntries(EXPERIENCE_DIMENSIONS.map((d) => [d, rating.nullable().optional()])) as Record<
    ExperienceDimension,
    z.ZodOptional<z.ZodNullable<typeof rating>>
  >,
)

// An absolute http(s) link, e.g. to the job posting.
const link = z
  .string()
  .trim()
  .max(2000)
  .pipe(z.url({ protocol: /^https?$/, message: "Use an http or https link" }))

const fields = {
  kind: z.enum(INTERVIEW_KINDS),
  candidateName: z.string().trim().min(1).max(200),
  candidateEmail: z.string().trim().toLowerCase().pipe(z.email()),
  position: z.string().trim().min(1).max(200),
  jobDescriptionUrl: link.nullable(),
  // A current member of the workspace.
  interviewerId: z.string().min(1),
  heldAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString()),
  durationMinutes: z.number().int().min(1).max(INTERVIEW_MAX_MINUTES),
  scores,
  experience,
  body: z.string().max(INTERVIEW_BODY_MAX_LENGTH).nullable(),
}

export const createInterviewBody = z.object({
  ...fields,
  kind: fields.kind.default("technical"),
  jobDescriptionUrl: fields.jobDescriptionUrl.optional(),
  experience: experience.optional(),
  body: fields.body.optional(),
})

export const patchInterviewBody = z.object({
  kind: fields.kind.optional(),
  candidateName: fields.candidateName.optional(),
  candidateEmail: fields.candidateEmail.optional(),
  position: fields.position.optional(),
  jobDescriptionUrl: fields.jobDescriptionUrl.optional(),
  interviewerId: fields.interviewerId.optional(),
  heldAt: fields.heldAt.optional(),
  durationMinutes: fields.durationMinutes.optional(),
  scores: scores.partial().optional(),
  experience: experience.optional(),
  body: fields.body.optional(),
})

export type CreateInterviewInput = z.infer<typeof createInterviewBody>
export type PatchInterviewInput = z.infer<typeof patchInterviewBody>
