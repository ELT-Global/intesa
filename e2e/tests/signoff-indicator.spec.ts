import { expect, type Page, test } from "@playwright/test"
import { workspaceWithMember } from "../support/members"
import { createProject, createTaskViaApi } from "../support/projects"

const card = (page: Page, title: string) => page.getByRole("button", { name: new RegExp(title) })

test("cards tick once when reviewed, twice when tested, and are outlined when both", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, graceId } = await workspaceWithMember(page, browser)
  const project = await createProject(page, workspaceId, "Project")
  const signoff = async (title: string, answers: object) => {
    const task = await createTaskViaApi(page, project.id, { title })
    const res = await page.request.patch(`/api/tasks/${task.id}`, { data: answers })
    expect(res.ok()).toBe(true)
  }
  await createTaskViaApi(page, project.id, { title: "Untouched" })
  await signoff("Nobody checked", { reviewedById: null, testedById: null })
  await signoff("Only reviewed", { reviewedById: graceId })
  await signoff("Only tested", { testedById: adaId })
  await signoff("Fully signed", { reviewedById: graceId, testedById: adaId })
  await page.goto(`/w/${slug}/projects/${project.id}/board`)

  // No tick for an unanswered or "Nobody" sign-off.
  await expect(card(page, "Untouched").getByRole("img", { name: /Reviewed|Tested/ })).toHaveCount(0)
  await expect(
    card(page, "Nobody checked").getByRole("img", { name: /Reviewed|Tested/ }),
  ).toHaveCount(0)

  await card(page, "Only reviewed").getByRole("img", { name: "Reviewed" }).hover()
  const tip = page.getByRole("dialog")
  await expect(tip).toContainText("Reviewed by")
  await expect(tip).toContainText("Grace Hopper")
  await expect(tip).not.toContainText("Tested by")
  await page.mouse.move(0, 0)
  await expect(tip).toHaveCount(0)

  await card(page, "Only tested").getByRole("img", { name: "Tested" }).hover()
  await expect(tip).toContainText("Tested by")
  await expect(tip).toContainText("Ada Lovelace")
  await expect(tip).not.toContainText("Reviewed by")
  await page.mouse.move(0, 0)
  await expect(tip).toHaveCount(0)

  await card(page, "Fully signed").getByRole("img", { name: "Reviewed and Tested" }).hover()
  await expect(tip).toContainText("Grace Hopper")
  await expect(tip).toContainText("Ada Lovelace")

  // Only the card signed off both ways is outlined.
  await expect(card(page, "Fully signed")).toHaveAttribute("data-signed-off", "true")
  await expect(card(page, "Only reviewed")).not.toHaveAttribute("data-signed-off")
  await expect(card(page, "Only tested")).not.toHaveAttribute("data-signed-off")
})
