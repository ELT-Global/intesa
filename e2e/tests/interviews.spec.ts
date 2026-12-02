import { expect, test } from "@playwright/test"
import { createWorkspace, signIn, uniqueEmail, uniqueName } from "../support/auth"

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
