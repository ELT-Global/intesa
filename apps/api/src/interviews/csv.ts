import {
  EXPERIENCE_DIMENSIONS,
  type ExperienceDimension,
  INTERVIEW_CRITERIA,
  INTERVIEW_RUBRIC,
  type InterviewCriterion,
  type InterviewKind,
} from "./schemas"

// The interviews spreadsheet the web page and `intesa interview export` both produce, so an
// export reads the same wherever it was made. Shared with clients through ../schemas, so it
// imports nothing but the schemas.

/** What a row needs: an interview as the API lists it (with notes), plus its web link. */
export type InterviewCsvRow = {
  candidateName: string
  candidateEmail: string
  position: string
  jobDescriptionUrl: string | null
  kind: InterviewKind
  interviewer: { name: string }
  heldAt: string
  durationMinutes: number
  scores: Record<InterviewCriterion, number>
  experience: Record<ExperienceDimension, number | null>
  resume: { name: string; shareUrl: string } | null
  body?: string | null
  /** The interview in the web app (members only). */
  url: string
}

export type InterviewCsvOptions = {
  /** The zone dates and times are written in; the exporter's own by default. */
  timeZone?: string
}

const KIND_LABELS: Record<InterviewKind, string> = { technical: "Technical" }

/** The mean of the ratings given, to one decimal; null while none is. */
export function interviewAverage(ratings: Record<string, number | null>): number | null {
  const given = Object.values(ratings).filter((r): r is number => r !== null)
  if (given.length === 0) return null
  return Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 10) / 10
}

/**
 * Notes as plain text for a spreadsheet cell: Markdown marks dropped, links and images as their
 * text followed by the address, list items and line breaks kept.
 */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt: string, url: string) =>
      alt ? `${alt} (${url})` : url,
    )
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, text: string, url: string) =>
      text === url ? url : `${text} (${url})`,
    )
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^(\s*)[*+]\s+/gm, "$1- ")
    .replace(/^(\s*)- \[[ xX]\]\s+/gm, "$1- ")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

// A cell as spreadsheets read it: quoted when it holds a comma, quote or line break, and text
// that a spreadsheet would run as a formula (=, +, -, @) starts with an apostrophe instead.
function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "number") return String(value)
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

const pad = (n: number) => String(n).padStart(2, "0")

// The date and time an instant shows on a wall clock in `timeZone`.
function wallClock(iso: string, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  )
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

/** The file name an export is saved under: interviews-<workspace>-<YYYY-MM-DD>.csv. */
export function interviewsCsvName(workspaceSlug: string, now = new Date()) {
  return `interviews-${workspaceSlug}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`
}

/**
 * The interviews as a CSV spreadsheet: one row per interview with everything about the
 * candidate, headers in plain words, scores as numbers (1 Poor, 2 Fair, 3 Good, 4 Excellent) so
 * they can be sorted and averaged, the notes as plain text and the resume as its shareable link.
 * UTF-8 with a byte-order mark and CRLF line ends, which Excel expects.
 */
export function interviewsCsv(rows: InterviewCsvRow[], opts: InterviewCsvOptions = {}): string {
  const timeZone = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const header = [
    "Candidate",
    "Email",
    "Position",
    "Job description",
    "Interview type",
    "Interviewer",
    "Date",
    `Time (${timeZone})`,
    "Duration (minutes)",
    ...INTERVIEW_CRITERIA.map((c) => `${INTERVIEW_RUBRIC[c].label} (1-4)`),
    "Average (1-4)",
    ...EXPERIENCE_DIMENSIONS.map((d) => `${INTERVIEW_RUBRIC[d].label} (1-4)`),
    "Experience average (1-4)",
    "Resume",
    "Resume link",
    "Notes",
    "Interview link",
  ]
  const lines = rows.map((i) => {
    const { date, time } = wallClock(i.heldAt, timeZone)
    return [
      i.candidateName,
      i.candidateEmail,
      i.position,
      i.jobDescriptionUrl,
      KIND_LABELS[i.kind],
      i.interviewer.name,
      date,
      time,
      i.durationMinutes,
      ...INTERVIEW_CRITERIA.map((c) => i.scores[c]),
      interviewAverage(i.scores),
      ...EXPERIENCE_DIMENSIONS.map((d) => i.experience[d]),
      interviewAverage(i.experience),
      i.resume?.name,
      i.resume?.shareUrl,
      i.body ? markdownToText(i.body) : null,
      i.url,
    ]
  })
  return `﻿${[header, ...lines].map((line) => line.map(cell).join(",")).join("\r\n")}\r\n`
}
