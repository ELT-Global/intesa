import { expect, test } from "@playwright/test"
import { createWorkspace, sameOrigin, signIn, uniqueEmail, uniqueName } from "../support/auth"
import { workspaceIdBySlug } from "../support/projects"

const PDF = "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"

test("records a technical interview with position, scores, experience, notes and a resume, then edits it", async ({
  page,
}) => {
  await signIn(page, { email: uniqueEmail(), name: "Rhea Lead" })
  const slug = await createWorkspace(page, uniqueName())
  await page.goto(`/w/${slug}/home`)
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Interviews" })
    .click()
  await expect(page.getByRole("heading", { name: "Interviews." })).toBeVisible()
  await expect(page.getByText("No interviews yet.")).toBeVisible()

  await page.getByRole("button", { name: "New interview" }).click()
  const sheet = page.getByRole("dialog", { name: "New interview" })
  await sheet.getByLabel("Name").fill("Ada Lovelace")
  await sheet.getByLabel("Email").fill("ada@example.test")
  await sheet.getByLabel("Position").fill("Senior Backend Engineer")
  await sheet.getByLabel("Job description").fill("https://jobs.example.test/backend")
  await expect(sheet.getByRole("link", { name: "Open the job description" })).toHaveAttribute(
    "href",
    "https://jobs.example.test/backend",
  )
  // The interviewer starts as whoever records it.
  await expect(sheet.getByRole("button", { name: "Change interviewer" })).toContainText("Rhea Lead")
  await sheet.getByLabel("When").fill("2026-11-30T10:30")
  await sheet.getByRole("button", { name: "45 minutes" }).click()

  const theory = sheet.getByRole("radiogroup", { name: "Theory" })
  await theory.getByRole("radio", { name: "3 Good" }).click()
  await expect(theory.getByRole("radio", { name: "3 Good" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  // What the chosen rating means for the criterion, from the rubric.
  await expect(theory).toHaveAccessibleDescription(
    "Solid grasp of the concepts and their trade-offs.",
  )
  // The three core scores are required.
  await sheet.getByRole("button", { name: "Record interview" }).click()
  await expect(sheet.getByRole("alert")).toContainText("Score Theory, Practical and Communication")
  await expect(sheet.getByRole("radiogroup", { name: "Practical" })).toHaveAttribute(
    "aria-invalid",
    "true",
  )
  await sheet
    .getByRole("radiogroup", { name: "Practical" })
    .getByRole("radio", { name: "4 Excellent" })
    .click()
  await sheet
    .getByRole("radiogroup", { name: "Communication" })
    .getByRole("radio", { name: "2 Fair" })
    .click()
  // No neutral option on the scale.
  await expect(theory.getByRole("radio")).toHaveCount(4)

  // Experience is optional; judge two of its dimensions.
  await sheet
    .getByRole("radiogroup", { name: "Depth" })
    .getByRole("radio", { name: "4 Excellent" })
    .click()
  await sheet
    .getByRole("radiogroup", { name: "AI", exact: true })
    .getByRole("radio", { name: "3 Good" })
    .click()
  await expect(sheet.getByRole("radiogroup", { name: "Industry" })).toHaveAccessibleDescription(
    "Not judged.",
  )

  await sheet.getByLabel("Upload resume").setInputFiles({
    name: "ada-cv.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(PDF),
  })
  await expect(sheet.getByText("ada-cv.pdf")).toBeVisible()
  await sheet.getByRole("textbox", { name: "Interview notes" }).click()
  await page.keyboard.type("Solved the **graph** problem quickly.")
  await sheet.getByRole("button", { name: "Record interview" }).click()

  // Saving keeps the sheet open on the recorded interview.
  const saved = page.getByRole("dialog", { name: "Interview" })
  await expect(saved.getByRole("link", { name: "Open ada-cv.pdf" })).toBeVisible()
  await saved.getByRole("button", { name: "Close" }).first().click()

  const row = page
    .getByRole("table", { name: "Interviews" })
    .getByRole("row")
    .filter({ hasText: "Ada Lovelace" })
  await expect(row).toContainText("Rhea Lead")
  await expect(row.getByRole("link", { name: "Senior Backend Engineer" })).toHaveAttribute(
    "href",
    "https://jobs.example.test/backend",
  )
  await expect(row).toContainText("45m")
  await expect(row).toContainText("3Good")
  await expect(row).toContainText("4Excellent")
  await expect(row).toContainText("2Fair")
  await expect(row).toContainText("3.0/4")
  // Experience: the mean of Depth 4 and AI 3.
  await expect(row).toContainText("3.5/4")
  const resume = row.getByRole("link", { name: /resume, ada-cv\.pdf/ })
  const res = await page.request.get((await resume.getAttribute("href")) ?? "")
  expect(res.headers()["content-type"]).toBe("application/pdf")

  // Edit: raise a score, clear an experience rating, and save.
  await row.getByText("Ada Lovelace").click()
  const edit = page.getByRole("dialog", { name: "Interview" })
  await expect(edit.getByText("Solved the")).toBeVisible()
  await edit
    .getByRole("radiogroup", { name: "Communication" })
    .getByRole("radio", { name: "3 Good" })
    .click()
  await edit
    .getByRole("radiogroup", { name: "AI", exact: true })
    .getByRole("radio", { name: "3 Good" })
    .click()
  await edit.getByRole("button", { name: "Save" }).click()
  await expect(edit).toBeHidden()
  await expect(row).toContainText("3.3/4")
  await expect(row).toContainText("4.0/4")

  // Delete after confirming.
  await row.getByText("Ada Lovelace").click()
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await page.getByRole("button", { name: "Delete interview" }).click()
  await expect(page.getByText("No interviews yet.")).toBeVisible()
})

test("filters the list and exports what is shown as an HR spreadsheet", async ({ page }) => {
  await signIn(page, { email: uniqueEmail(), name: "Rhea Lead" })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  const me = ((await (await page.request.get("/api/me")).json()) as { user: { id: string } }).user
  const record = async (data: Record<string, unknown>) => {
    const res = await page.request.post(`/api/workspaces/${workspaceId}/interviews`, {
      data: {
        interviewerId: me.id,
        durationMinutes: 60,
        ...data,
      },
    })
    expect(res.status()).toBe(201)
    return ((await res.json()) as { interview: { id: string } }).interview
  }
  const ada = await record({
    candidateName: "Ada Lovelace",
    candidateEmail: "ada@example.test",
    position: "Backend Engineer",
    heldAt: "2026-12-01T10:00:00Z",
    scores: { theory: 4, practical: 4, communication: 3 },
    body: "Strong on **trade-offs**.",
  })
  await record({
    candidateName: "Grace Hopper",
    candidateEmail: "grace@example.test",
    position: "Site Reliability Engineer",
    heldAt: "2026-11-20T10:00:00Z",
    scores: { theory: 2, practical: 2, communication: 3 },
  })
  const upload = await page.request.put(`/api/interviews/${ada.id}/resume`, {
    multipart: {
      file: { name: "ada-cv.pdf", mimeType: "application/pdf", buffer: Buffer.from(PDF) },
    },
    headers: sameOrigin.headers,
  })
  expect(upload.status()).toBe(200)

  await page.goto(`/w/${slug}/interviews`)
  const table = page.getByRole("table", { name: "Interviews" })
  await expect(table.getByRole("row")).toHaveCount(3)
  await expect(page.getByRole("status").filter({ hasText: "2 interviews" })).toBeVisible()

  // Filters narrow the list and live in the URL.
  await page.getByLabel("Position").selectOption("Backend Engineer")
  await expect(table.getByRole("row")).toHaveCount(2)
  await expect(page).toHaveURL(/position=Backend/)
  await expect(page.getByRole("status").filter({ hasText: "1 of 2" })).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await page.getByLabel("Scores").selectOption("leans-no")
  await expect(table.getByRole("row")).toHaveCount(2)
  await expect(table).toContainText("Grace Hopper")
  await page.getByLabel("Scores").selectOption("")
  await page.getByLabel("Held from").fill("2026-11-25")
  await expect(table.getByRole("row")).toHaveCount(2)
  await expect(table).toContainText("Ada Lovelace")

  // The export holds what is shown, with the notes as text and a resume link that opens
  // without signing in.
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export CSV" }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(
    new RegExp(`^interviews-${slug}-\\d{4}-\\d{2}-\\d{2}\\.csv$`),
  )
  const csv = await streamText(await file.createReadStream())
  const lines = csv.replace(/^﻿/, "").split("\r\n")
  expect(lines[0]).toContain("Candidate,Email,Position,Job description,Interview type,Interviewer")
  expect(lines).toHaveLength(3)
  expect(lines[1]).toContain("Ada Lovelace,ada@example.test,Backend Engineer")
  expect(lines[1]).toContain("Strong on trade-offs.")
  const share = /(https?:\/\/[^,]+\/api\/shared\/resumes\/[\w-]+)/.exec(lines[1] as string)?.[1]
  expect(share).toBeDefined()
  // A fresh browser context has no session: the link alone must open the resume.
  const anonymous = await page.context().browser()?.newContext()
  const opened = await anonymous?.request.get(
    new URL(new URL(share as string).pathname, page.url()).toString(),
  )
  expect(opened?.status()).toBe(200)
  expect(opened?.headers()["content-type"]).toBe("application/pdf")
  await anonymous?.close()

  // The resume's share link can also be copied from the interview.
  await table.getByText("Ada Lovelace").click()
  await expect(page.getByRole("button", { name: "Copy share link" })).toBeVisible()
})

async function streamText(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
  return Buffer.concat(chunks).toString("utf8")
}
