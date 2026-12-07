import { statSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import {
  EXPERIENCE_DIMENSIONS,
  type ExperienceDimension,
  INTERVIEW_CRITERIA,
  INTERVIEW_MAX_MINUTES,
  INTERVIEW_RATING_LABELS,
  INTERVIEW_RUBRIC,
  type InterviewCriterion,
  type InterviewRating,
  interviewsCsv,
  interviewsCsvName,
  isRealDate,
} from "@intesa/api/schemas"
import { relativeTime } from "@intesa/task-query"
import { z } from "zod"
import { checkFile } from "../client/artifacts"
import { people } from "../client/candidates"
import { dryRunWrite, type Http } from "../client/http"
import { links } from "../client/links"
import { pickOne, resolver } from "../client/resolve"
import { confirmDestructive } from "../io/prompt"
import { CliError, invalid, usageError } from "../output/errors"
import { renderMarkdown } from "../output/markdown"
import { rows, section } from "../output/render"
import { formatTable } from "../output/table"
import { type Ctx, defineCommand, defineGroup } from "../registry/define"
import { readBody, userIds } from "./task/shared"

type Listed = Awaited<ReturnType<typeof listInterviews>>[number]
type Detail = Awaited<ReturnType<typeof getInterview>>

// The API's interview with what the CLI adds: the web link and both averages.
type Shown<I> = I & { url: string; average: number; experienceAverage: number | null }

const interviewArg = {
  name: "interview",
  required: true,
  description: "Interview id, its web link, or the candidate's email or name",
} as const

// --- Ratings ---------------------------------------------------------------------------------

// A rating as typed: its number or its word (lowercase), which help and the schema list.
const RATING_WORDS = Object.fromEntries(
  Object.entries(INTERVIEW_RATING_LABELS).map(([n, label]) => [label.toLowerCase(), Number(n)]),
) as Record<string, InterviewRating>
const RATING_CHOICES = ["1", "2", "3", "4", ...Object.keys(RATING_WORDS)] as [string, ...string[]]

const rating = (description: string) =>
  z
    .enum(RATING_CHOICES)
    .transform((s) => (RATING_WORDS[s] ?? Number(s)) as InterviewRating)
    .meta({ placeholder: "1-4", description })

const ratingText = (r: InterviewRating) => `${r} ${INTERVIEW_RATING_LABELS[r]}`

const mean = (values: (InterviewRating | null)[]) => {
  const given = values.filter((v): v is InterviewRating => v !== null)
  if (given.length === 0) return null
  return Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 10) / 10
}

type Rating = ReturnType<typeof rating>

// What the score is about, as help reads it before the list of choices.
const focus = (key: InterviewCriterion | ExperienceDimension) =>
  INTERVIEW_RUBRIC[key].focus.replace(/\.$/, "")

const scoreFlag = (c: InterviewCriterion) => rating(focus(c))

// Required on create, optional on edit.
const requiredScores = Object.fromEntries(
  INTERVIEW_CRITERIA.map((c) => [c, scoreFlag(c)]),
) as Record<InterviewCriterion, Rating>
const optionalScores = Object.fromEntries(
  INTERVIEW_CRITERIA.map((c) => [c, scoreFlag(c).optional()]),
) as Record<InterviewCriterion, z.ZodOptional<Rating>>

const experienceFlag = (d: ExperienceDimension, clearable: boolean) =>
  rating(`Optional. ${focus(d)}${clearable ? `; --no-${d} clears it` : ""}`)

// Optional on create; on edit `--no-<dimension>` clears one.
const newExperience = Object.fromEntries(
  EXPERIENCE_DIMENSIONS.map((d) => [d, experienceFlag(d, false).optional()]),
) as Record<ExperienceDimension, z.ZodOptional<Rating>>
const editedExperience = Object.fromEntries(
  EXPERIENCE_DIMENSIONS.map((d) => [d, experienceFlag(d, true).nullable().optional()]),
) as Record<ExperienceDimension, z.ZodOptional<z.ZodNullable<Rating>>>

function experienceOf(flags: Record<string, unknown>) {
  const given = EXPERIENCE_DIMENSIONS.filter((d) => flags[d] !== undefined)
  return given.length
    ? (Object.fromEntries(given.map((d) => [d, flags[d]])) as Partial<
        Record<ExperienceDimension, InterviewRating | null>
      >)
    : undefined
}

// --- When and the resume -----------------------------------------------------------------

// `2026-12-01 10:30` (local time), an ISO instant with an offset, or `now`.
function heldAt(value: string): string {
  const text = value.trim()
  if (text.toLowerCase() === "now") return new Date().toISOString()
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(:\d{2})?)$/.exec(text)
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(text)
  const date = local ? new Date(`${local[1]}T${local[2]}`) : zoned ? new Date(text) : undefined
  if (!date || Number.isNaN(date.getTime())) {
    throw usageError(
      `invalid value "${value}" for --at`,
      'Use "YYYY-MM-DD HH:MM" in local time, an ISO time with an offset, or now.',
    )
  }
  return date.toISOString()
}

function minutes(value: number | undefined) {
  if (
    value !== undefined &&
    (!Number.isInteger(value) || value < 1 || value > INTERVIEW_MAX_MINUTES)
  )
    throw usageError(`--duration must be whole minutes, 1 to ${INTERVIEW_MAX_MINUTES}`)
  return value
}

const RESUME = /\.(pdf|docx?|odt)$/i

// Checked before anything is sent, like the server would.
function resumeFile(ctx: Ctx, path: string) {
  const file = checkFile(resolve(ctx.cwd, path), path)
  if (!RESUME.test(file.name))
    throw invalid(`${file.name}: resumes must be PDF, Word (.doc, .docx) or OpenDocument (.odt)`)
  return file
}

const resumeUrl = (http: Http, interviewId: string) =>
  `${http.host}/api/interviews/${encodeURIComponent(interviewId)}/resume`

async function uploadResume(http: Http, interviewId: string, file: { path: string; name: string }) {
  const body = new FormData()
  body.set("file", new File([await Bun.file(file.path).bytes()], file.name))
  const res = await http.request(resumeUrl(http, interviewId), { method: "PUT", body })
  return ((await res.json()) as { interview: Detail }).interview
}

// --- Loading -------------------------------------------------------------------------------

// With `body`, each interview's notes too (exports).
async function listInterviews(ctx: Ctx, opts: { body?: boolean } = {}) {
  const { id: workspaceId } = await resolver(ctx).workspace()
  const { client } = await ctx.http()
  const res = await client.api.workspaces[":workspaceId"].interviews.$get({
    param: { workspaceId },
    query: opts.body ? { body: "true" } : {},
  })
  return (await res.json()).interviews
}

// --- Filters (list and export) ---------------------------------------------------------------

const averageFlag = (description: string) =>
  z.number().min(1).max(4).optional().meta({ placeholder: "1-4", description })

const filterFlags = {
  position: z
    .string()
    .optional()
    .meta({ placeholder: "text", description: "Only positions containing this text" }),
  interviewer: z.string().optional().meta({
    placeholder: "person",
    description: "Only interviews taken by this person: @me, an email or a name",
    complete: people,
  }),
  candidate: z.string().optional().meta({
    placeholder: "text",
    description: "Only candidates whose name or email contains this text",
  }),
  from: z.string().optional().meta({
    placeholder: "YYYY-MM-DD",
    description: "Only interviews held on or after this day (local time)",
  }),
  to: z.string().optional().meta({
    placeholder: "YYYY-MM-DD",
    description: "Only interviews held on or before this day (local time)",
  }),
  minAverage: averageFlag(
    "Only interviews whose Theory, Practical and Communication average at least this",
  ),
  maxAverage: averageFlag(
    "Only interviews whose Theory, Practical and Communication average at most this",
  ),
}

type FilterFlags = {
  position?: string
  interviewer?: string
  candidate?: string
  from?: string
  to?: string
  minAverage?: number
  maxAverage?: number
}

const pad2 = (n: number) => String(n).padStart(2, "0")
// The local calendar day an interview was held on, as --from and --to compare it.
const localDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// The workspace's interviews that pass the filters, the most recent first. Every flag is
// checked before anything is fetched.
async function filtered(ctx: Ctx, flags: FilterFlags, opts: { body?: boolean } = {}) {
  for (const flag of ["from", "to"] as const) {
    const value = flags[flag]
    if (value !== undefined && !isRealDate(value))
      throw usageError(`invalid value "${value}" for --${flag}: expected a date as YYYY-MM-DD`)
  }
  const interviewerId = flags.interviewer ? (await userIds(ctx, [flags.interviewer]))[0] : undefined
  const has = (text: string, part?: string) =>
    part === undefined || text.toLowerCase().includes(part.toLowerCase())
  return (await listInterviews(ctx, opts)).filter((i) => {
    const day = localDay(i.heldAt)
    const average = mean(Object.values(i.scores)) as number
    return (
      has(i.position, flags.position) &&
      (has(i.candidateName, flags.candidate) || has(i.candidateEmail, flags.candidate)) &&
      (interviewerId === undefined || i.interviewer.id === interviewerId) &&
      (flags.from === undefined || day >= flags.from) &&
      (flags.to === undefined || day <= flags.to) &&
      (flags.minAverage === undefined || average >= flags.minAverage) &&
      (flags.maxAverage === undefined || average <= flags.maxAverage)
    )
  })
}

async function getInterview(ctx: Ctx, id: string) {
  const { client } = await ctx.http()
  const res = await client.api.interviews[":interviewId"].$get({ param: { interviewId: id } })
  return (await res.json()).interview
}

// A web link (…/interviews?interview=<id>), an id, then the candidate's email or name. A
// candidate interviewed more than once is ambiguous by name and email: use the id.
async function findInterview(ctx: Ctx, ref: string): Promise<Detail> {
  if (/^https?:\/\//i.test(ref)) {
    const id = URL.canParse(ref) ? new URL(ref).searchParams.get("interview") : null
    if (!id) throw usageError(`the link "${ref}" does not point at an interview (no ?interview=)`)
    return getInterview(ctx, id)
  }
  const list = await listInterviews(ctx)
  const found = pickOne(list, ref, {
    noun: "interview",
    ids: (i) => [i.id],
    names: (i) => [i.candidateEmail, i.candidateName],
    label: (i) => `${i.candidateName} on ${i.heldAt.slice(0, 10)} (${i.id})`,
    hint: list.length ? undefined : "This workspace has no interviews yet.",
  })
  return getInterview(ctx, found.id)
}

async function shown<I extends Listed>(ctx: Ctx, interviews: I[]): Promise<Shown<I>[]> {
  const [{ host }, { slug }] = await Promise.all([ctx.http(), resolver(ctx).workspace()])
  return interviews.map((i) => ({
    ...i,
    url: links.interview(host, slug, i.id),
    average: mean(Object.values(i.scores)) as number,
    experienceAverage: mean(Object.values(i.experience)),
  }))
}
const shownOne = async <I extends Listed>(ctx: Ctx, interview: I) =>
  (await shown(ctx, [interview]))[0] as Shown<I>

// --- Output --------------------------------------------------------------------------------

const scoresText = (i: Listed) =>
  INTERVIEW_CRITERIA.map((c) => `${INTERVIEW_RUBRIC[c].label[0]}${i.scores[c]}`).join(" ")

function listRows(ctx: Ctx, interviews: Shown<Listed>[]) {
  const when = (iso: string) => (ctx.mode.tty ? iso.slice(0, 10) : iso)
  return interviews.map((i) => ({
    id: i.id,
    date: when(i.heldAt),
    candidate: ctx.mode.tty ? i.candidateName : `${i.candidateName} <${i.candidateEmail}>`,
    position: i.position,
    interviewer: i.interviewer.name,
    scores: `${scoresText(i)} (${i.average.toFixed(1)})`,
    experience: i.experienceAverage === null ? "—" : i.experienceAverage.toFixed(1),
  }))
}

const LIST_COLUMNS = ["date", "candidate", "position", "interviewer", "scores", "experience"]

function format(ctx: Ctx, i: Shown<Detail>, raw: boolean) {
  const { mode } = ctx
  const when = (iso: string) => (mode.tty ? relativeTime(iso) : iso)
  const properties = [
    { name: "Position", value: i.position },
    { name: "Job description", value: i.jobDescriptionUrl ?? "—" },
    { name: "Kind", value: i.kind },
    { name: "Interviewer", value: i.interviewer.name },
    { name: "When", value: mode.tty ? new Date(i.heldAt).toLocaleString() : i.heldAt },
    { name: "Duration", value: `${i.durationMinutes} min` },
    { name: "Resume", value: i.resume ? i.resume.name : "—" },
    { name: "Updated", value: when(i.updatedAt) },
  ]
  const scores = [
    ...INTERVIEW_CRITERIA.map((c) => ({
      name: INTERVIEW_RUBRIC[c].label,
      value: ratingText(i.scores[c]),
    })),
    { name: "Average", value: i.average.toFixed(1) },
  ]
  const judged = EXPERIENCE_DIMENSIONS.flatMap((d) => {
    const r = i.experience[d]
    return r === null ? [] : [{ name: INTERVIEW_RUBRIC[d].label, value: ratingText(r) }]
  })
  const sections = [
    section(mode, `${i.candidateName} <${i.candidateEmail}>`, `${i.url}\n`),
    rows(mode, properties, ["name", "value"]),
    section(mode, "Scores", rows(mode, scores, ["name", "value"])),
    section(
      mode,
      "Experience",
      judged.length ? rows(mode, judged, ["name", "value"]) : "None judged.\n",
    ),
  ]
  if (i.body?.trim()) {
    const notes = mode.tty && !raw ? renderMarkdown(i.body, mode) : `${i.body.trimEnd()}\n`
    sections.push(section(mode, "Notes", notes))
  }
  return sections.join("\n")
}

// --- Commands ------------------------------------------------------------------------------

const list = defineCommand({
  name: "list",
  aliases: ["ls"],
  summary: "List the workspace's interviews",
  description:
    "List the workspace's interviews, the most recent first. Text output shows Theory,\n" +
    "Practical and Communication as T P C with their average, and the average of the\n" +
    "experience dimensions judged. --json adds `average`, `experienceAverage` and `url`.",
  flags: z.object(filterFlags),
  context: ["workspace"],
  output: "interview",
  examples: [
    "intesa interview list",
    "intesa interview list --position backend --json --fields candidateName,heldAt,average",
    "intesa iv ls --interviewer @me --from 2026-11-01 --min-average 3",
  ],
  run: async (ctx, _args, flags) => shown(ctx, await filtered(ctx, flags)),
  human: (ctx, interviews) =>
    formatTable(listRows(ctx, interviews), LIST_COLUMNS, {
      tty: ctx.mode.tty,
      width: ctx.mode.width,
      color: ctx.mode.color,
    }),
})

const view = defineCommand({
  name: "view",
  summary: "Show an interview",
  description:
    "Show an interview: the candidate, position, interviewer, when and how long, the scores\n" +
    "with what each rating means, the experience judged and the notes. On a terminal the notes\n" +
    "are rendered; --raw prints their markdown source.",
  args: [interviewArg],
  flags: z.object({
    raw: z
      .boolean()
      .default(false)
      .meta({ description: "Print the notes as markdown, without rendering them" }),
  }),
  context: ["workspace"],
  output: "interviewDetail",
  paged: true,
  examples: [
    "intesa interview view ada@example.com",
    "intesa iv view 3aa90503-37f8-49de-a2c3-9b0a9e5294ac --json",
  ],
  run: async (ctx, { interview }) => shownOne(ctx, await findInterview(ctx, interview)),
  human: (ctx, interview, flags) => format(ctx, interview, flags.raw),
})

const notesFlags = {
  body: z
    .string()
    .optional()
    .meta({ short: "b", placeholder: "text", description: "Notes (markdown)" }),
  bodyFile: z.string().optional().meta({
    short: "F",
    placeholder: "file",
    description: "Read the notes from a file (- for stdin)",
  }),
}

const create = defineCommand({
  name: "create",
  aliases: ["new"],
  summary: "Record a technical interview",
  description:
    "Record a technical interview. Theory, Practical and Communication are required, each\n" +
    "1 Poor, 2 Fair, 3 Good or 4 Excellent (the number or the word; there is no middle). The\n" +
    "seven experience dimensions are optional and judge what the candidate has done, not\n" +
    'years. --at takes local time ("2026-12-01 10:30"), an ISO time with an offset, or now.\n' +
    "The interviewer defaults to you. A resume (PDF, .doc, .docx or .odt, up to 5 MB) is\n" +
    "uploaded after the interview is saved.",
  flags: z.object({
    candidate: z
      .string()
      .meta({ short: "n", placeholder: "name", description: "The candidate's name" }),
    email: z
      .string()
      .meta({ short: "e", placeholder: "email", description: "The candidate's email" }),
    position: z.string().meta({
      placeholder: "title",
      description: "The position interviewed for, e.g. Senior Backend Engineer",
    }),
    jobUrl: z
      .string()
      .optional()
      .meta({ placeholder: "url", description: "A link to the job description" }),
    interviewer: z.string().default("@me").meta({
      short: "i",
      placeholder: "person",
      description: "Who took it: @me, an email or a name",
      complete: people,
    }),
    at: z.string().meta({ placeholder: "when", description: "When it was held" }),
    duration: z
      .number()
      .meta({ short: "d", placeholder: "minutes", description: "How long it took" }),
    ...requiredScores,
    ...newExperience,
    ...notesFlags,
    resume: z
      .string()
      .optional()
      .meta({ short: "r", placeholder: "file", description: "The candidate's resume" }),
  }),
  context: ["workspace"],
  output: "interviewDetail",
  examples: [
    'intesa interview create -n "Ada Lovelace" -e ada@example.com --position "Backend Engineer" --at "2026-12-01 10:30" -d 60 --theory 4 --practical good --communication 3',
    'intesa iv create -n "Grace Hopper" -e grace@example.com --position SRE --at now -d 45 --theory 3 --practical 3 --communication 4 --depth 4 --ai 3 -r cv.pdf -F notes.md',
  ],
  async run(ctx, _args, flags) {
    const at = heldAt(flags.at)
    const duration = minutes(flags.duration)
    const file = flags.resume === undefined ? undefined : resumeFile(ctx, flags.resume)
    const body = await readBody(ctx, flags)
    const [interviewerId] = await userIds(ctx, [flags.interviewer])
    const { id: workspaceId } = await resolver(ctx).workspace()
    const http = await ctx.http()
    const res = await http.client.api.workspaces[":workspaceId"].interviews.$post({
      param: { workspaceId },
      json: {
        candidateName: flags.candidate,
        candidateEmail: flags.email,
        position: flags.position,
        jobDescriptionUrl: flags.jobUrl,
        interviewerId: interviewerId as string,
        heldAt: at,
        durationMinutes: duration as number,
        scores: {
          theory: flags.theory as InterviewRating,
          practical: flags.practical as InterviewRating,
          communication: flags.communication as InterviewRating,
        },
        experience: experienceOf(flags),
        body: body || undefined,
      },
    })
    let interview: Detail = (await res.json()).interview
    if (file) interview = await withResume(http, interview, file)
    ctx.done(`Recorded ${interview.candidateName}'s interview`)
    return shownOne(ctx, interview)
  },
  human: (ctx, interview) => format(ctx, interview, false),
})

// The interview is saved first; a resume the server refuses is reported without losing it.
async function withResume(http: Http, interview: Detail, file: { path: string; name: string }) {
  try {
    return await uploadResume(http, interview.id, file)
  } catch (err) {
    if (err instanceof CliError) {
      throw new CliError(`the interview was saved, but the resume was not: ${err.message}`, {
        code: err.code,
        exitCode: err.exitCode,
        hint: `Retry with \`intesa interview edit ${interview.id} --resume ${file.name}\`.`,
      })
    }
    throw err
  }
}

const edit = defineCommand({
  name: "edit",
  summary: "Change an interview",
  description:
    "Change any part of an interview; what is not given stays as it is. --no-job-url clears\n" +
    "the link, --no-<dimension> (e.g. --no-depth) clears an experience rating and --no-resume\n" +
    "deletes the resume. The three core scores can be changed but not cleared.",
  args: [interviewArg],
  flags: z.object({
    candidate: z.string().optional().meta({ short: "n", placeholder: "name", description: "Name" }),
    email: z.string().optional().meta({ short: "e", placeholder: "email", description: "Email" }),
    position: z.string().optional().meta({ placeholder: "title", description: "Position" }),
    jobUrl: z.string().nullable().optional().meta({
      placeholder: "url",
      description: "Job description link; --no-job-url clears it",
    }),
    interviewer: z.string().optional().meta({
      short: "i",
      placeholder: "person",
      description: "Who took it: @me, an email or a name",
      complete: people,
    }),
    at: z.string().optional().meta({ placeholder: "when", description: "When it was held" }),
    duration: z
      .number()
      .optional()
      .meta({ short: "d", placeholder: "minutes", description: "How long it took" }),
    ...optionalScores,
    ...editedExperience,
    ...notesFlags,
    resume: z.string().nullable().optional().meta({
      short: "r",
      placeholder: "file",
      description: "Replace the resume; --no-resume deletes it",
    }),
  }),
  context: ["workspace"],
  output: "interviewDetail",
  examples: [
    "intesa interview edit ada@example.com --communication 4 --industry 3",
    "intesa iv edit 3aa90503-37f8-49de-a2c3-9b0a9e5294ac --no-ai --resume cv-v2.pdf",
  ],
  async run(ctx, { interview: ref }, flags) {
    const at = flags.at === undefined ? undefined : heldAt(flags.at)
    const duration = minutes(flags.duration)
    const file = typeof flags.resume === "string" ? resumeFile(ctx, flags.resume) : undefined
    const body = await readBody(ctx, flags)
    const interviewerId =
      flags.interviewer === undefined ? undefined : (await userIds(ctx, [flags.interviewer]))[0]
    const scores = Object.fromEntries(
      INTERVIEW_CRITERIA.filter((c) => flags[c] !== undefined).map((c) => [c, flags[c]]),
    ) as Partial<Record<InterviewCriterion, InterviewRating>>
    const patch = {
      candidateName: flags.candidate,
      candidateEmail: flags.email,
      position: flags.position,
      jobDescriptionUrl: flags.jobUrl,
      interviewerId,
      heldAt: at,
      durationMinutes: duration,
      scores: Object.keys(scores).length ? scores : undefined,
      experience: experienceOf(flags),
      body: body === undefined ? undefined : body || null,
    }
    const changes = Object.values(patch).some((v) => v !== undefined)
    if (!changes && flags.resume === undefined) {
      throw usageError("nothing to change: pass a flag for what to change (see --help)")
    }
    const found = await findInterview(ctx, ref)
    const http = await ctx.http()
    let interview = found
    if (changes) {
      const res = await http.client.api.interviews[":interviewId"].$patch({
        param: { interviewId: found.id },
        json: patch,
      })
      interview = (await res.json()).interview
    }
    if (file) interview = await withResume(http, interview, file)
    if (flags.resume === null && interview.resume) {
      const res = await http.client.api.interviews[":interviewId"].resume.$delete({
        param: { interviewId: interview.id },
      })
      interview = (await res.json()).interview
    }
    return shownOne(ctx, interview)
  },
  human: (ctx, interview) => format(ctx, interview, false),
})

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const download = defineCommand({
  name: "download",
  summary: "Download an interview's resume",
  description:
    "Save the candidate's resume to ./<name>, to --output PATH (a directory receives it under\n" +
    "its own name), or with `-o -` write the bytes to stdout. An existing file is never\n" +
    "replaced unless --force is given. Exits 5 when the interview has no resume.",
  args: [interviewArg],
  flags: z.object({
    output: z.string().optional().meta({
      short: "o",
      placeholder: "path",
      description: "Where to save it (- for stdout); default ./<name>",
    }),
    force: z.boolean().default(false).meta({ description: "Replace an existing file" }),
  }),
  context: ["workspace"],
  output: "interviewResume",
  examples: [
    "intesa interview download ada@example.com",
    "intesa iv download ada@example.com -o ~/Downloads --force",
  ],
  async run(ctx, { interview: ref }, flags) {
    const interview = await findInterview(ctx, ref)
    if (!interview.resume) {
      throw new CliError(`${interview.candidateName}'s interview has no resume`, {
        code: "NOT_FOUND",
        exitCode: 5,
      })
    }
    const http = await ctx.http()
    const url = resumeUrl(http, interview.id)
    if (flags.output === "-") {
      await Bun.write(Bun.stdout, await http.request(url))
      return
    }
    // Names come from the server; never let one choose a directory.
    const name = basename(interview.resume.name)
    let path = resolve(ctx.cwd, flags.output ?? name)
    if (isDirectory(path)) path = join(path, name)
    if (!flags.force && (await Bun.file(path).exists())) {
      throw new CliError(`${path} already exists`, {
        code: "CONFLICT",
        exitCode: 6,
        hint: "Pass --force to replace it, or -o to choose another path.",
      })
    }
    if (ctx.globals.dryRun) dryRunWrite(ctx, path, { name, size: interview.resume.size })
    await Bun.write(path, await http.request(url))
    ctx.done(`Saved ${name} (${interview.resume.size} bytes) to ${path}`)
    return { id: interview.id, ...interview.resume, path }
  },
  human: () => "",
})

const exportCsv = defineCommand({
  name: "export",
  summary: "Export interviews as a CSV spreadsheet for HR",
  description:
    "Write the interviews that pass the filters (the same as `list`) as a CSV spreadsheet, the\n" +
    "one the web page exports: candidate, email, position and job link, interviewer, date and\n" +
    "time (local), duration, every score as a number (1 Poor to 4 Excellent) with the\n" +
    "averages, the notes as plain text, the resume's shareable link (it opens without signing\n" +
    "in) and the interview's web link. UTF-8 with a byte-order mark, for Excel. Saved to\n" +
    "./interviews-<workspace>-<date>.csv, to --output PATH (a directory receives it under that\n" +
    "name), or with `-o -` written to stdout. An existing file is never replaced without --force.",
  flags: z.object({
    ...filterFlags,
    output: z.string().optional().meta({
      short: "o",
      placeholder: "path",
      description: "Where to save it (- for stdout); default ./interviews-<workspace>-<date>.csv",
    }),
    force: z.boolean().default(false).meta({ description: "Replace an existing file" }),
  }),
  context: ["workspace"],
  output: "interviewExport",
  examples: [
    "intesa interview export",
    "intesa interview export --position backend --from 2026-11-01 -o ~/Downloads",
    "intesa iv export --min-average 3 -o - > shortlist.csv",
  ],
  async run(ctx, _args, flags) {
    const interviews = await shown(ctx, await filtered(ctx, flags, { body: true }))
    const csv = interviewsCsv(interviews)
    if (flags.output === "-") {
      ctx.stdout(csv)
      return
    }
    const { slug } = await resolver(ctx).workspace()
    const name = interviewsCsvName(slug)
    let path = resolve(ctx.cwd, flags.output ?? name)
    if (isDirectory(path)) path = join(path, name)
    if (!flags.force && (await Bun.file(path).exists())) {
      throw new CliError(`${path} already exists`, {
        code: "CONFLICT",
        exitCode: 6,
        hint: "Pass --force to replace it, or -o to choose another path.",
      })
    }
    if (ctx.globals.dryRun) dryRunWrite(ctx, path, { interviews: interviews.length })
    await Bun.write(path, csv)
    const count = `${interviews.length} interview${interviews.length === 1 ? "" : "s"}`
    ctx.done(`Exported ${count} to ${path}`)
    return { path, count: interviews.length }
  },
  human: () => "",
})

const remove = defineCommand({
  name: "delete",
  summary: "Delete an interview",
  description:
    "Delete an interview with its scores, notes and resume. It cannot be undone. Asks first on\n" +
    "a terminal; otherwise --yes is required.",
  args: [interviewArg],
  context: ["workspace"],
  output: "deleted",
  examples: ["intesa interview delete ada@example.com", "intesa iv delete <id> --yes"],
  async run(ctx, { interview: ref }) {
    const interview = await findInterview(ctx, ref)
    await confirmDestructive(
      ctx,
      `Delete ${interview.candidateName}'s interview of ${interview.heldAt.slice(0, 10)}?`,
    )
    const { client } = await ctx.http()
    await client.api.interviews[":interviewId"].$delete({ param: { interviewId: interview.id } })
    ctx.done(`Deleted ${interview.candidateName}'s interview`)
    return { id: interview.id, name: interview.candidateName, deleted: true }
  },
  human: () => "",
})

export default defineGroup({
  name: "interview",
  aliases: ["iv"],
  summary: "List, record, edit and delete technical interviews",
  description:
    "Interviews of candidates, recorded per workspace: the position and its job description,\n" +
    "who took it, when and for how long, the scores, the candidate's experience, notes and a\n" +
    "resume. Every score is 1 Poor, 2 Fair, 3 Good or 4 Excellent, with no neutral middle.\n" +
    "Theory, Practical and Communication are required; the experience dimensions\n" +
    "(Architecture, Depth, Breadth, Currency, Passion, AI, Industry) are optional. An\n" +
    "interview is named by its id, its web link, or the candidate's email or name.",
  commands: [list, view, create, edit, download, exportCsv, remove],
  examples: [
    "intesa interview list",
    "intesa iv view ada@example.com",
    "intesa iv export --position backend -o ~/Downloads",
    'intesa iv create -n "Ada Lovelace" -e ada@example.com --position "Backend Engineer" --at now -d 60 --theory 4 --practical 3 --communication 4',
  ],
})
