import { describe, expect, test } from "bun:test"
import {
  addMember,
  type Client,
  createTestApp,
  setupProject,
  signIn,
  type TestApp,
  userId,
} from "./helpers"

const NOT_JUDGED = {
  architecture: null,
  depth: null,
  breadth: null,
  currency: null,
  passion: null,
  ai: null,
  industry: null,
}

const PDF = "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"

const uploadResume = (
  client: Client,
  id: string,
  content: string | Buffer = PDF,
  name = "cv.pdf",
  type = "application/pdf",
) => {
  const body = new FormData()
  body.set("file", new File([content], name, { type }))
  return client.request(`/api/interviews/${id}/resume`, { method: "PUT", body })
}

async function setup(t: TestApp) {
  const { owner, workspaceId } = await setupProject(t, "lead@example.com")
  const ownerId = await userId(t, "lead@example.com")
  const input = {
    candidateName: "Ada Lovelace",
    candidateEmail: "Ada@Example.com",
    position: "Senior Backend Engineer",
    interviewerId: ownerId,
    heldAt: "2026-11-30T10:00:00+05:30",
    durationMinutes: 45,
    scores: { theory: 3, practical: 4, communication: 2 },
  }
  return { owner, workspaceId, ownerId, input }
}

describe("interviews", () => {
  test("records a technical interview and lists it for the workspace", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, ownerId, input } = await setup(t)

    const created = await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, {
      ...input,
      jobDescriptionUrl: "https://jobs.example.com/backend",
      experience: { depth: 4, ai: 2, industry: null },
      body: "## Notes\nStrong on **algorithms**.",
    })
    expect(created.status).toBe(201)
    const interview = created.body.interview
    expect(interview).toMatchObject({
      kind: "technical",
      candidateName: "Ada Lovelace",
      candidateEmail: "ada@example.com",
      position: "Senior Backend Engineer",
      jobDescriptionUrl: "https://jobs.example.com/backend",
      interviewer: { id: ownerId, name: expect.any(String) },
      heldAt: "2026-11-30T04:30:00.000Z",
      durationMinutes: 45,
      scores: { theory: 3, practical: 4, communication: 2 },
      experience: { ...NOT_JUDGED, depth: 4, ai: 2 },
      resume: null,
      body: "## Notes\nStrong on **algorithms**.",
    })

    const later = await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, {
      ...input,
      candidateName: "Grace Hopper",
      heldAt: "2026-12-01T09:00:00Z",
    })
    // Experience is optional, and so is the job description.
    expect(later.body.interview.experience).toEqual(NOT_JUDGED)
    expect(later.body.interview.jobDescriptionUrl).toBeNull()

    const list = await owner.call("GET", `/api/workspaces/${workspaceId}/interviews`)
    expect(list.status).toBe(200)
    // Most recent first, without descriptions.
    expect(list.body.interviews.map((i: { candidateName: string }) => i.candidateName)).toEqual([
      "Grace Hopper",
      "Ada Lovelace",
    ])
    expect(list.body.interviews[0]).not.toHaveProperty("body")
  })

  test("scores use the 4-point scale and inputs are checked", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, input } = await setup(t)
    const post = (body: object) =>
      owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, body)

    for (const bad of [0, 5, 2.5]) {
      expect(
        (await post({ ...input, scores: { theory: bad, practical: 1, communication: 1 } })).status,
      ).toBe(400)
    }
    // The three core scores are required; experience ones are not.
    expect((await post({ ...input, scores: undefined })).status).toBe(400)
    expect(
      (await post({ ...input, scores: { theory: 3, practical: 3, communication: null } })).status,
    ).toBe(400)
    expect((await post({ ...input, experience: { depth: 5 } })).status).toBe(400)
    expect((await post({ ...input, experience: { years: 3 } })).status).toBe(400)
    expect((await post({ ...input, position: " " })).status).toBe(400)
    expect((await post({ ...input, jobDescriptionUrl: "javascript:alert(1)" })).status).toBe(400)
    expect((await post({ ...input, jobDescriptionUrl: "not a link" })).status).toBe(400)
    expect((await post({ ...input, kind: "behavioural" })).status).toBe(400)
    expect((await post({ ...input, candidateEmail: "nope" })).status).toBe(400)
    expect((await post({ ...input, candidateName: "  " })).status).toBe(400)
    expect((await post({ ...input, durationMinutes: 0 })).status).toBe(400)
    expect((await post({ ...input, heldAt: "yesterday" })).status).toBe(400)

    // The interviewer has to be in the workspace.
    await signIn(t.app, "stranger@example.com")
    const stranger = await userId(t, "stranger@example.com")
    const res = await post({ ...input, interviewerId: stranger })
    expect(res.status).toBe(400)
    expect(res.body.message).toContain("interviewer")
  })

  test("any member edits an interview; others cannot see it", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, input } = await setup(t)
    const { body } = await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, input)
    const id = body.interview.id

    const member = await signIn(t.app, "member@example.com")
    const memberId = await addMember(t, workspaceId, "member@example.com")
    const patched = await member.call("PATCH", `/api/interviews/${id}`, {
      interviewerId: memberId,
      durationMinutes: 60,
      scores: { communication: 1 },
      position: "Staff Engineer",
      jobDescriptionUrl: "https://jobs.example.com/staff",
      experience: { architecture: 3, passion: 4 },
      body: "Good listener.",
    })
    expect(patched.status).toBe(200)
    expect(patched.body.interview).toMatchObject({
      interviewer: { id: memberId },
      durationMinutes: 60,
      scores: { theory: 3, practical: 4, communication: 1 },
      position: "Staff Engineer",
      experience: { ...NOT_JUDGED, architecture: 3, passion: 4 },
      body: "Good listener.",
    })
    // A core score cannot be cleared; experience, the link and the description can.
    expect(
      (await member.call("PATCH", `/api/interviews/${id}`, { scores: { communication: null } }))
        .status,
    ).toBe(400)
    const cleared = await member.call("PATCH", `/api/interviews/${id}`, {
      experience: { architecture: null },
      jobDescriptionUrl: null,
      body: "",
    })
    expect(cleared.body.interview.experience).toEqual({ ...NOT_JUDGED, passion: 4 })
    expect(cleared.body.interview.jobDescriptionUrl).toBeNull()
    expect(cleared.body.interview.body).toBeNull()

    const outsider = await signIn(t.app, "outsider@example.com")
    expect((await outsider.call("GET", `/api/interviews/${id}`)).status).toBe(404)
    expect(
      (await outsider.call("PATCH", `/api/interviews/${id}`, { durationMinutes: 5 })).status,
    ).toBe(404)
    expect((await outsider.call("GET", `/api/workspaces/${workspaceId}/interviews`)).status).toBe(
      404,
    )

    expect((await member.call("DELETE", `/api/interviews/${id}`)).status).toBe(204)
    expect((await owner.call("GET", `/api/interviews/${id}`)).status).toBe(404)
  })

  test("a resume is uploaded, replaced, served and removed", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, input } = await setup(t)
    const { body } = await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, input)
    const id = body.interview.id

    const res = await uploadResume(owner, id)
    expect(res.status).toBe(200)
    const { interview } = (await res.json()) as { interview: { resume: unknown } }
    expect(interview.resume).toMatchObject({ name: "cv.pdf", mimeType: "application/pdf" })

    const file = await owner.request(`/api/interviews/${id}/resume`)
    expect(file.status).toBe(200)
    expect(file.headers.get("content-type")).toBe("application/pdf")
    expect(await file.text()).toBe(PDF)

    const docx = await uploadResume(owner, id, "not a zip", "cv.docx", "")
    expect(docx.status).toBe(400)
    const image = await uploadResume(owner, id, "x", "me.png", "image/png")
    expect(image.status).toBe(400)
    expect(((await image.json()) as { message: string }).message).toContain("Resumes must be PDF")

    const replaced = await uploadResume(owner, id, `${PDF}% v2\n`, "cv-v2.pdf")
    expect(
      ((await replaced.json()) as { interview: { resume: { name: string } } }).interview.resume
        .name,
    ).toBe("cv-v2.pdf")
    expect(await t.db.selectFrom("interviewResumes").selectAll().execute()).toHaveLength(1)

    const removed = await owner.call("DELETE", `/api/interviews/${id}/resume`)
    expect(removed.status).toBe(200)
    expect(removed.body.interview.resume).toBeNull()
    expect((await owner.request(`/api/interviews/${id}/resume`)).status).toBe(404)

    // The resume goes with its interview.
    await uploadResume(owner, id)
    await owner.call("DELETE", `/api/interviews/${id}`)
    expect(await t.db.selectFrom("interviewResumes").selectAll().execute()).toEqual([])
  })

  test("a resume's shareable link opens it without signing in, until it is replaced", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, input } = await setup(t)
    const { body } = await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, input)
    const id = body.interview.id

    const first = (
      (await (await uploadResume(owner, id)).json()) as {
        interview: { resume: { shareUrl: string } }
      }
    ).interview.resume.shareUrl
    expect(first).toMatch(/^http:\/\/localhost:3000\/api\/shared\/resumes\/[\w-]{32}$/)
    const path = new URL(first).pathname

    // No session at all: the token is the permission.
    const shared = await t.app.request(path)
    expect(shared.status).toBe(200)
    expect(await shared.text()).toBe(PDF)
    expect(shared.headers.get("content-type")).toBe("application/pdf")
    expect(shared.headers.get("x-robots-tag")).toContain("noindex")
    expect((await t.app.request("/api/shared/resumes/not-a-token")).status).toBe(404)

    // Members see the same link in lists.
    const list = await owner.call("GET", `/api/workspaces/${workspaceId}/interviews`)
    expect(list.body.interviews[0].resume.shareUrl).toBe(first)

    // A new resume is a new link; the old one stops working.
    const next = (
      (await (
        await uploadResume(
          owner,
          id,
          `${PDF}% v2
`,
          "cv2.pdf",
        )
      ).json()) as {
        interview: { resume: { shareUrl: string } }
      }
    ).interview.resume.shareUrl
    expect(next).not.toBe(first)
    expect((await t.app.request(path)).status).toBe(404)
    expect((await t.app.request(new URL(next).pathname)).status).toBe(200)

    await owner.call("DELETE", `/api/interviews/${id}/resume`)
    expect((await t.app.request(new URL(next).pathname)).status).toBe(404)
  })

  test("lists include the notes only when asked, for exports", async () => {
    const t = await createTestApp()
    const { owner, workspaceId, input } = await setup(t)
    await owner.call("POST", `/api/workspaces/${workspaceId}/interviews`, {
      ...input,
      body: "Notes",
    })
    const url = `/api/workspaces/${workspaceId}/interviews`
    expect((await owner.call("GET", url)).body.interviews[0]).not.toHaveProperty("body")
    expect((await owner.call("GET", `${url}?body=true`)).body.interviews[0].body).toBe("Notes")
    expect((await owner.call("GET", `${url}?body=yes`)).status).toBe(400)
  })
})
