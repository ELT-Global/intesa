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

/** Anything rated on the 4-point scale: a core criterion or an experience dimension. */
export type InterviewScoreKey = InterviewCriterion | ExperienceDimension

// The words and rubric the web form, the CLI and the agent skill show; the API stores numbers.
// A 4-point scale with no neutral middle: 1-2 lean no, 3-4 lean yes.
export const INTERVIEW_RATING_LABELS: Record<InterviewRating, string> = {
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
export const INTERVIEW_RUBRIC: Record<InterviewScoreKey, Scale> = {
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
