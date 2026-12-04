import { describe, expect, test } from "bun:test"
import {
  type InterviewCsvRow,
  interviewsCsv,
  interviewsCsvName,
  markdownToText,
} from "../src/interviews/csv"

const row = (over: Partial<InterviewCsvRow> = {}): InterviewCsvRow => ({
  candidateName: "Ada Lovelace",
  candidateEmail: "ada@example.com",
  position: "Backend Engineer",
  jobDescriptionUrl: "https://jobs.example.com/backend",
  kind: "technical",
  interviewer: { name: "Alan Owner" },
  heldAt: "2026-12-01T05:00:00.000Z",
  durationMinutes: 60,
  scores: { theory: 4, practical: 3, communication: 3 },
  experience: {
    architecture: null,
    depth: 4,
    breadth: null,
    currency: null,
    passion: null,
    ai: 3,
    industry: null,
  },
  resume: { name: "ada-cv.pdf", shareUrl: "https://pm.example.com/api/shared/resumes/tok" },
  body: "## Summary\nStrong on **trade-offs**, see [the repo](https://github.com/ada/x).\n\n* Missed clock skew",
  url: "https://pm.example.com/w/acme/interviews?interview=1",
  ...over,
})

// Simple cells split on commas; the tests below avoid quoted commas where they use this.
const cellsOf = (line: string) => line.split(",")

describe("interviews CSV", () => {
  test("one row per interview under plain-word headers, for Excel", () => {
    const csv = interviewsCsv([row()], { timeZone: "Asia/Kolkata" })
    expect(csv.startsWith("﻿")).toBe(true)
    expect(csv.endsWith("\r\n")).toBe(true)
    const [header, first] = csv.slice(1).split("\r\n")
    expect(cellsOf(header as string)).toEqual([
      "Candidate",
      "Email",
      "Position",
      "Job description",
      "Interview type",
      "Interviewer",
      "Date",
      "Time (Asia/Kolkata)",
      "Duration (minutes)",
      "Theory (1-4)",
      "Practical (1-4)",
      "Communication (1-4)",
      "Average (1-4)",
      "Architecture (1-4)",
      "Depth (1-4)",
      "Breadth (1-4)",
      "Currency (1-4)",
      "Passion (1-4)",
      "AI (1-4)",
      "Industry (1-4)",
      "Experience average (1-4)",
      "Resume",
      "Resume link",
      "Notes",
      "Interview link",
    ])
    // The notes hold line breaks, so that cell is quoted; everything before it is plain.
    expect(
      first?.startsWith(
        "Ada Lovelace,ada@example.com,Backend Engineer,https://jobs.example.com/backend,Technical,Alan Owner,2026-12-01,10:30,60,4,3,3,3.3,,4,,,,3,,3.5,ada-cv.pdf,https://pm.example.com/api/shared/resumes/tok,",
      ),
    ).toBe(true)
    // Line breaks inside the notes stay inside their quoted cell; only rows end in CRLF.
    expect(first).toContain(
      '"Summary\nStrong on trade-offs, see the repo (https://github.com/ada/x).\n\n- Missed clock skew"',
    )
    expect(first?.endsWith(",https://pm.example.com/w/acme/interviews?interview=1")).toBe(true)
  })

  test("dates follow the time zone asked for", () => {
    const utc = interviewsCsv([row()], { timeZone: "UTC" })
    expect(utc).toContain("Time (UTC)")
    expect(utc).toContain(",2026-12-01,05:00,")
    const la = interviewsCsv([row()], { timeZone: "America/Los_Angeles" })
    expect(la).toContain(",2026-11-30,21:00,")
  })

  test("quotes what needs it and never lets a cell run as a formula", () => {
    const csv = interviewsCsv(
      [
        row({
          candidateName: 'Grace "Amazing" Hopper',
          position: '=HYPERLINK("http://evil")',
          interviewer: { name: "@mention, really" },
          jobDescriptionUrl: null,
          resume: null,
          body: null,
          experience: {
            architecture: null,
            depth: null,
            breadth: null,
            currency: null,
            passion: null,
            ai: null,
            industry: null,
          },
        }),
      ],
      { timeZone: "UTC" },
    )
    const line = csv.split("\r\n")[1] as string
    expect(line).toContain('"Grace ""Amazing"" Hopper"')
    expect(line).toContain(`"'=HYPERLINK(""http://evil"")"`)
    expect(line).toContain(`"'@mention, really"`)
    // No job link, experience, resume or notes: empty cells, not "null".
    expect(line).not.toContain("null")
    expect(line).toContain(",,Technical,")
  })

  test("an export with no interviews is just the header", () => {
    expect(interviewsCsv([], { timeZone: "UTC" }).split("\r\n")).toHaveLength(2)
  })

  test("names the file after the workspace and the day", () => {
    expect(interviewsCsvName("acme", new Date(2026, 11, 4))).toBe("interviews-acme-2026-12-04.csv")
  })

  test("notes lose their Markdown but keep their words, links and lists", () => {
    expect(
      markdownToText(
        "# Title\n> quoted\n\n- [x] done\n+ item\n`code` and _em_ and ~~old~~\n![shot](https://x/y.png)",
      ),
    ).toBe("Title\nquoted\n\n- done\n- item\ncode and em and old\nshot (https://x/y.png)")
  })
})
