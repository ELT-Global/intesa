import { expect, type Page, test } from "@playwright/test"
import { createWorkspace, sameOrigin, signIn, uniqueEmail, uniqueName } from "../support/auth"
import { createProject, createTaskViaApi, workspaceIdBySlug } from "../support/projects"

// A 1×1 PNG, served for every GitHub image so the browser has something to load.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/AY2hPgAAAABJRU5ErkJggg==",
  "base64",
)
const IMAGE_HOST = "https://private-user-images.githubusercontent.com"

// What the API would find in the linked PRs' descriptions. GitHub cannot be reached from the
// test server, so the browser's request for them is answered here.
const images = (pullRequestId: string) => [
  { pullRequestId, repo: "acme/web", number: 12, src: `${IMAGE_HOST}/1/before.png`, alt: "Before" },
  { pullRequestId, repo: "acme/web", number: 12, src: `${IMAGE_HOST}/1/after.png`, alt: "After" },
  { pullRequestId, repo: "acme/web", number: 12, src: `${IMAGE_HOST}/1/plain.png`, alt: null },
]

async function setup(page: Page, found = images) {
  await signIn(page, { email: uniqueEmail() })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  expect(
    (await page.request.post(`/api/workspaces/${workspaceId}/github`, sameOrigin)).status(),
  ).toBe(201)
  const project = await createProject(page, workspaceId, uniqueName("Shots"))
  const task = await createTaskViaApi(page, project.id, { title: "Toolbar spacing" })
  const linked = await page.request.patch(`/api/tasks/${task.id}`, {
    data: { pullRequest: "acme/web#12" },
  })
  expect(linked.status()).toBe(200)
  const { pullRequests } = (await linked.json()).task as { pullRequests: { id: string }[] }
  await page.route(`**/api/tasks/${task.id}/pull-requests/images`, (route) =>
    route.fulfill({ json: { images: found(pullRequests[0]?.id ?? "") } }),
  )
  await page.route(`${IMAGE_HOST}/**`, (route) =>
    route.fulfill({ body: PNG, contentType: "image/png" }),
  )
  // Waited for, so a strip that is absent is absent after the answer, not before it.
  const answered = page.waitForResponse(`**/api/tasks/${task.id}/pull-requests/images`)
  await page.goto(`/w/${slug}/projects/${project.id}/board?task=${task.id}`)
  await answered
  return page.getByRole("region", { name: "Images from pull requests" })
}

test("a linked PR's screenshots show with the description and step through in a lightbox", async ({
  page,
}) => {
  const strip = await setup(page)
  const thumbs = strip.getByRole("button")
  await expect(thumbs).toHaveCount(3)
  await expect(thumbs.nth(2)).toHaveAccessibleName("View Screenshot from acme/web#12")

  await thumbs.nth(1).click()
  const lightbox = page.getByRole("dialog", { name: /After/ })
  await expect(lightbox).toBeVisible()
  await expect(lightbox.getByText("2 / 3")).toBeVisible()
  await expect(lightbox.getByRole("link", { name: "acme/web#12" })).toHaveAttribute(
    "href",
    "https://github.com/acme/web/pull/12",
  )
  const shown = page.getByRole("dialog").getByRole("img")

  await page.keyboard.press("ArrowRight")
  await expect(shown).toHaveAttribute("src", `${IMAGE_HOST}/1/plain.png`)
  // Past the last image it wraps to the first, and back again.
  await page.keyboard.press("ArrowRight")
  await expect(shown).toHaveAttribute("alt", "Before")
  await page.keyboard.press("ArrowLeft")
  await expect(page.getByText("3 / 3")).toBeVisible()
  await page.getByRole("button", { name: "Previous image" }).click()
  await expect(shown).toHaveAttribute("alt", "After")

  // Escape closes the lightbox and leaves the task open.
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Next image" })).toBeHidden()
  await expect(strip).toBeVisible()
})

test("a linked PR without screenshots adds nothing to the description", async ({ page }) => {
  const strip = await setup(page, () => [])
  await expect(page.getByRole("region", { name: "Pull requests" })).toContainText("#12")
  await expect(strip).toHaveCount(0)
})
