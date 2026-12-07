import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { removeSandboxes, startServer, type TestServer, world } from "./helpers"

let server: TestServer
beforeAll(async () => {
  server = await startServer()
})
afterAll(() => {
  server.stop()
  removeSandboxes()
})

const PDF = "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"

// The flags every new interview needs, for Ada unless overridden.
const required = (over: Record<string, string> = {}) => {
  const flags: Record<string, string> = {
    candidate: "Ada Lovelace",
    email: "ada@example.com",
    position: "Backend Engineer",
    at: "2026-12-01 10:30",
    duration: "60",
    theory: "4",
    practical: "good",
    communication: "3",
    ...over,
  }
  return Object.entries(flags).flatMap(([k, v]) => [`--${k}`, v])
}

// A signed-in owner of workspace "Acme" with a resume on disk; `record` adds an interview
// through the API.
async function setup(opts: { scope?: "read" | "write" } = {}) {
  const w = await world(server, opts)
  const resume = join(w.box.root, "work", "ada-cv.pdf")
  writeFileSync(resume, PDF)
  const record = async (body: Record<string, unknown> = {}) => {
    const res = await w.session.call("POST", `/api/workspaces/${w.workspace.id}/interviews`, {
      candidateName: "Grace Hopper",
      candidateEmail: "grace@example.com",
      position: "Site Reliability Engineer",
      interviewerId: w.me,
      heldAt: "2026-11-20T09:00:00Z",
      durationMinutes: 45,
      scores: { theory: 2, practical: 3, communication: 2 },
      ...body,
    })
    if (res.status !== 201) throw new Error(`interview failed: ${JSON.stringify(res.body)}`)
    return res.body.interview as { id: string }
  }
  const interviewUrl = (id: string) =>
    `${server.url}/w/${w.workspace.slug}/interviews?interview=${id}`
  return { ...w, resume, record, interviewUrl }
}

describe("interview create", () => {
  test("records an interview with scores, experience, notes and a resume", async () => {
    const { box, me, interviewUrl } = await setup()
    const r = await box.run(
      [
        "interview",
        "create",
        ...required(),
        "--job-url",
        "https://jobs.example.com/backend",
        "--depth",
        "excellent",
        "--ai",
        "2",
        "-b",
        "Strong on **trade-offs**.",
        "-r",
        "ada-cv.pdf",
        "--json",
      ],
      { env: { TZ: "Asia/Kolkata" } },
    )
    expect(r.stderr).toContain("Recorded Ada Lovelace's interview")
    expect(r.exitCode).toBe(0)
    const interview = r.json()
    expect(interview).toMatchObject({
      kind: "technical",
      candidateName: "Ada Lovelace",
      candidateEmail: "ada@example.com",
      position: "Backend Engineer",
      jobDescriptionUrl: "https://jobs.example.com/backend",
      interviewer: { id: me, name: "Alan Owner" },
      // --at is local time: 10:30 in India is 05:00 UTC.
      heldAt: "2026-12-01T05:00:00.000Z",
      durationMinutes: 60,
      scores: { theory: 4, practical: 3, communication: 3 },
      average: 3.3,
      experience: { depth: 4, ai: 2, architecture: null, industry: null },
      experienceAverage: 3,
      resume: { name: "ada-cv.pdf", mimeType: "application/pdf" },
      body: "Strong on **trade-offs**.",
    })
    expect(interview.url).toBe(interviewUrl(interview.id))
  })

  test("the three core scores, the position and when are required; inputs are checked first", async () => {
    const { box, session, workspace } = await setup()
    const without = (flag: string) => {
      const args = required()
      const at = args.indexOf(`--${flag}`)
      args.splice(at, 2)
      return args
    }
    for (const flag of ["theory", "practical", "communication", "position", "at", "duration"]) {
      const r = await box.run(["interview", "create", ...without(flag)])
      expect(r.exitCode, flag).toBe(2)
      expect(r.stderr, flag).toContain(`--${flag}`)
    }
    expect((await box.run(["iv", "create", ...required({ theory: "neutral" })])).exitCode).toBe(2)
    expect((await box.run(["iv", "create", ...required({ theory: "5" })])).exitCode).toBe(2)
    expect((await box.run(["iv", "create", ...required({ at: "yesterday" })])).exitCode).toBe(2)
    expect((await box.run(["iv", "create", ...required({ duration: "0" })])).exitCode).toBe(2)

    // A resume is checked before the interview is saved, so nothing is left behind.
    writeFileSync(join(box.root, "work", "cv.png"), "x")
    const png = await box.run(["iv", "create", ...required(), "-r", "cv.png"])
    expect(png.exitCode).toBe(8)
    expect(png.stderr).toContain("resumes must be PDF")
    expect((await box.run(["iv", "create", ...required(), "-r", "nope.pdf"])).exitCode).toBe(2)
    // The API checks the job link.
    const link = await box.run(["iv", "create", ...required(), "--job-url", "javascript:x"])
    expect(link.exitCode).toBe(8)

    const listed = await session.call("GET", `/api/workspaces/${workspace.id}/interviews`)
    expect(listed.body.interviews).toEqual([])
  })

  test("the interviewer must be a member; another member can be named", async () => {
    const { box, addPerson } = await setup()
    const mei = await addPerson("Mei Chen")
    const r = await box.run(["iv", "create", ...required(), "-i", mei.email, "--json"])
    expect(r.json().interviewer.name).toBe("Mei Chen")
    expect((await box.run(["iv", "create", ...required(), "-i", "nobody@x.com"])).exitCode).toBe(5)
  })

  test("--dry-run prints the request and records nothing", async () => {
    const { box, session, workspace } = await setup()
    const r = await box.run(["iv", "create", ...required(), "-r", "ada-cv.pdf", "--dry-run"])
    expect(r.exitCode).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({
      method: "POST",
      path: `/api/workspaces/${workspace.id}/interviews`,
      body: {
        candidateName: "Ada Lovelace",
        scores: { theory: 4, practical: 3, communication: 3 },
      },
    })
    const listed = await session.call("GET", `/api/workspaces/${workspace.id}/interviews`)
    expect(listed.body.interviews).toEqual([])
  })

  test("a read-only token cannot record one (exit 7)", async () => {
    const { box } = await setup({ scope: "read" })
    expect((await box.run(["iv", "create", ...required()])).exitCode).toBe(7)
  })
})

describe("interview list and view", () => {
  test("lists the most recent first, with filters, as JSON, ids and text", async () => {
    const { box, record, addPerson } = await setup()
    const mei = await addPerson("Mei Chen")
    const grace = await record()
    const ada = await record({
      candidateName: "Ada Lovelace",
      candidateEmail: "ada@example.com",
      position: "Backend Engineer",
      interviewerId: mei.id,
      heldAt: "2026-12-01T10:00:00Z",
      scores: { theory: 4, practical: 4, communication: 3 },
      experience: { depth: 4 },
    })

    const all = await box.run(["interview", "list", "--json"])
    expect(all.exitCode).toBe(0)
    expect(all.json().map((i: { id: string }) => i.id)).toEqual([ada.id, grace.id])
    expect(all.json()[0]).toMatchObject({ average: 3.7, experienceAverage: 4 })
    expect(all.json()[1].experienceAverage).toBeNull()

    expect((await box.run(["iv", "ls", "-q"])).stdout).toBe(`${ada.id}\n${grace.id}\n`)
    expect((await box.run(["iv", "ls", "--position", "backend", "-q"])).stdout).toBe(`${ada.id}\n`)
    expect((await box.run(["iv", "ls", "--interviewer", "@me", "-q"])).stdout).toBe(`${grace.id}\n`)
    expect((await box.run(["iv", "ls", "--candidate", "GRACE@", "-q"])).stdout).toBe(
      `${grace.id}\n`,
    )

    // Piped text: one tab-separated row each, scores as T P C with their average.
    const text = await box.run(["iv", "ls"])
    expect(text.stdout.split("\n")[0]).toBe(
      [
        "2026-12-01T10:00:00.000Z",
        "Ada Lovelace <ada@example.com>",
        "Backend Engineer",
        "Mei Chen",
        "T4 P4 C3 (3.7)",
        "4.0",
      ].join("\t"),
    )
    expect(text.stdout).toContain("T2 P3 C2 (2.3)\t—")
  })

  test("view finds an interview by email, name, id or link, and shows what each score means", async () => {
    const { box, record, interviewUrl } = await setup()
    const grace = await record({ experience: { industry: 3 }, body: "Asked about *on-call*." })
    for (const ref of ["grace@example.com", "grace hopper", grace.id, interviewUrl(grace.id)]) {
      const r = await box.run(["interview", "view", ref, "--json", "--fields", "id"])
      expect(r.exitCode, ref).toBe(0)
      expect(r.json(), ref).toEqual({ id: grace.id })
    }
    const text = await box.run(["iv", "view", "grace@example.com"])
    expect(text.stdout).toContain("Grace Hopper <grace@example.com>")
    expect(text.stdout).toContain("Theory\t2 Fair")
    expect(text.stdout).toContain("Average\t2.3")
    expect(text.stdout).toContain("Industry\t3 Good")
    expect(text.stdout).toContain("Asked about *on-call*.")

    expect((await box.run(["iv", "view", "nobody@example.com"])).exitCode).toBe(5)
  })

  test("a candidate interviewed twice is ambiguous by name, and the error lists both", async () => {
    const { box, record } = await setup()
    const first = await record()
    const second = await record({ heldAt: "2026-11-27T09:00:00Z" })
    const r = await box.run(["iv", "view", "Grace Hopper"])
    expect(r.exitCode).toBe(2)
    expect(r.stderr).toContain(first.id)
    expect(r.stderr).toContain(second.id)
  })
})

describe("interview edit", () => {
  test("changes only what is given, clears experience and the link, and swaps the resume", async () => {
    const { box, record, resume } = await setup()
    const grace = await record({
      jobDescriptionUrl: "https://jobs.example.com/sre",
      experience: { ai: 3, depth: 2 },
    })
    const r = await box.run([
      "interview",
      "edit",
      "grace@example.com",
      "--communication",
      "excellent",
      "--no-ai",
      "--passion",
      "4",
      "--no-job-url",
      "-r",
      resume,
      "--json",
    ])
    expect(r.exitCode).toBe(0)
    expect(r.json()).toMatchObject({
      id: grace.id,
      scores: { theory: 2, practical: 3, communication: 4 },
      experience: { ai: null, depth: 2, passion: 4 },
      jobDescriptionUrl: null,
      position: "Site Reliability Engineer",
      resume: { name: "ada-cv.pdf" },
    })

    const removed = await box.run(["iv", "edit", grace.id, "--no-resume", "--json"])
    expect(removed.json().resume).toBeNull()
  })

  test("needs something to change; core scores cannot be cleared", async () => {
    const { box, record } = await setup()
    await record()
    const none = await box.run(["iv", "edit", "grace@example.com"])
    expect(none.exitCode).toBe(2)
    expect(none.stderr).toContain("nothing to change")
    expect((await box.run(["iv", "edit", "grace@example.com", "--no-theory"])).exitCode).toBe(2)
  })
})

describe("interview download and delete", () => {
  test("downloads the resume to a file or stdout, never over a file without --force", async () => {
    const { box, record } = await setup()
    const grace = await record()
    const missing = await box.run(["iv", "download", grace.id])
    expect(missing.exitCode).toBe(5)
    expect(missing.stderr).toContain("has no resume")

    await box.run(["iv", "edit", grace.id, "-r", "ada-cv.pdf"])
    const out = join(box.root, "out")
    // A dry run says where it would save and saves nothing.
    const dry = await box.run(["iv", "download", grace.id, "-o", out, "--dry-run"])
    expect(dry.exitCode, dry.stderr).toBe(0)
    expect(dry.json()).toMatchObject({ method: "WRITE", path: out, body: { name: "ada-cv.pdf" } })
    expect(existsSync(out)).toBe(false)
    const saved = await box.run(["iv", "download", grace.id, "-o", out, "--json"])
    expect(saved.exitCode).toBe(0)
    expect(saved.json()).toMatchObject({ name: "ada-cv.pdf", path: out })
    expect(readFileSync(out, "utf8")).toBe(PDF)

    expect((await box.run(["iv", "download", grace.id, "-o", out])).exitCode).toBe(6)
    expect((await box.run(["iv", "download", grace.id, "-o", out, "--force"])).exitCode).toBe(0)
    expect((await box.run(["iv", "download", grace.id, "-o", "-"])).stdout).toBe(PDF)
  })

  test("delete needs --yes without a terminal, then deletes", async () => {
    const { box, record } = await setup()
    const grace = await record()
    const asked = await box.run(["iv", "delete", grace.id])
    expect(asked.exitCode).toBe(2)
    expect(asked.stderr).toContain("--yes")
    const r = await box.run(["iv", "delete", "grace@example.com", "--yes", "--json"])
    expect(r.json()).toEqual({ id: grace.id, name: "Grace Hopper", deleted: true })
    expect((await box.run(["iv", "view", grace.id])).exitCode).toBe(5)
    expect(existsSync(join(box.root, "work", "ada-cv.pdf"))).toBe(true)
  })
})

describe("interview filters and export", () => {
  // Two interviews: Grace (SRE, 2026-11-20, average 2.3, no resume) and Ada (Backend,
  // 2026-12-01, average 3.7, with a resume and notes).
  async function two() {
    const w = await setup()
    const grace = await w.record()
    const ada = await w.record({
      candidateName: "Ada Lovelace",
      candidateEmail: "ada@example.com",
      position: "Backend Engineer",
      heldAt: "2026-12-01T10:00:00Z",
      scores: { theory: 4, practical: 4, communication: 3 },
      experience: { depth: 4, ai: 3 },
      body: "## Summary\nStrong on **trade-offs**.",
    })
    await w.box.run(["iv", "edit", ada.id, "-r", "ada-cv.pdf"])
    return { ...w, grace, ada }
  }

  test("list filters by day and by the core average", async () => {
    const { box, grace, ada } = await two()
    const ids = async (...flags: string[]) => (await box.run(["iv", "ls", "-q", ...flags])).stdout
    expect(await ids("--from", "2026-11-25")).toBe(`${ada.id}\n`)
    expect(await ids("--to", "2026-11-25")).toBe(`${grace.id}\n`)
    expect(await ids("--min-average", "3")).toBe(`${ada.id}\n`)
    expect(await ids("--max-average", "2.9")).toBe(`${grace.id}\n`)
    expect(await ids("--from", "2026-12-02")).toBe("")
    const bad = await box.run(["iv", "ls", "--from", "2026-13-01"])
    expect(bad.exitCode).toBe(2)
    expect(bad.stderr).toContain("--from")
    expect((await box.run(["iv", "ls", "--min-average", "5"])).exitCode).toBe(2)
  })

  test("export writes the HR spreadsheet with shareable resume links", async () => {
    const { box, workspace, ada, interviewUrl } = await two()
    const r = await box.run(["iv", "export", "--json"], { env: { TZ: "UTC" } })
    expect(r.exitCode).toBe(0)
    expect(r.json().path).toContain(`interviews-${workspace.slug}-`)
    expect(r.json().count).toBe(2)
    const csv = readFileSync(r.json().path, "utf8")
    expect(csv.startsWith("﻿Candidate,Email,Position,")).toBe(true)
    const lines = csv.split("\r\n")
    expect(lines).toHaveLength(4)
    // Most recent first, as listed; notes as plain text; the resume as a public link.
    expect(lines[1]).toStartWith(
      "Ada Lovelace,ada@example.com,Backend Engineer,,Technical,Alan Owner,2026-12-01,10:00,45,4,4,3,3.7,,4,,,,3,,3.5,ada-cv.pdf,",
    )
    const share = /,(http[^,]+\/api\/shared\/resumes\/[\w-]+),/.exec(lines[1] as string)?.[1]
    expect(share).toBeDefined()
    // The link is on the server's public URL; the test server listens elsewhere.
    const resume = await fetch(server.url + new URL(share as string).pathname)
    expect(resume.status).toBe(200)
    expect(await resume.text()).toContain("%PDF-1.4")
    expect(lines[1]).toContain('"Summary\nStrong on trade-offs."')
    expect(lines[1]).toEndWith(`,${interviewUrl(ada.id)}`)
    expect(lines[2]).toStartWith("Grace Hopper,grace@example.com,Site Reliability Engineer,")

    // Never over an existing file without --force.
    expect((await box.run(["iv", "export", "-o", r.json().path])).exitCode).toBe(6)
  })

  test("export takes the list filters and can write to stdout", async () => {
    const { box } = await two()
    const r = await box.run(["iv", "export", "--position", "backend", "-o", "-"])
    expect(r.exitCode).toBe(0)
    const lines = r.stdout.split("\r\n")
    expect(lines).toHaveLength(3)
    expect(lines[1]).toStartWith("Ada Lovelace,")
    const none = await box.run(["iv", "export", "--from", "2027-01-01", "-o", "-"])
    expect(none.stdout.split("\r\n")).toHaveLength(2)
  })
})
