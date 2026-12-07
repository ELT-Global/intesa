import { expect, test } from "@playwright/test"
import { createWorkspace, signIn, uniqueEmail, uniqueName } from "../support/auth"
import {
  chatPair,
  createChannelViaApi,
  expectChatConnected,
  message,
  messageLog,
  pinViaApi,
  postMessageViaApi,
} from "../support/chat"
import { workspaceIdBySlug } from "../support/projects"

test("pins a message, jumps to it from the pinned list, and unpins it there", async ({ page }) => {
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada Lovelace" })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  const channel = await createChannelViaApi(page, workspaceId, { name: "launch" })
  await postMessageViaApi(page, channel.id, "Release checklist lives in the wiki")
  // Enough later messages that the first one scrolls out of view.
  for (let i = 1; i <= 40; i++) await postMessageViaApi(page, channel.id, `Status update ${i}`)

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const log = messageLog(page, "#launch")
  const target = message(log, "Ada Lovelace", "Release checklist")
  await expect(message(log, "Ada Lovelace", "Status update 40")).toBeInViewport()
  const pinnedButton = page.getByRole("button", { name: /^Pinned messages/ })
  await expect(pinnedButton).toHaveCount(0)

  await target.hover()
  await target.getByRole("button", { name: "Pin message" }).click()
  await expect(target).toHaveAccessibleName(/, pinned$/)
  await expect(target).toContainText("Pinned by Ada Lovelace")
  await expect(pinnedButton).toHaveAccessibleName("Pinned messages (1)")
  await target.hover()
  await expect(target.getByRole("button", { name: "Unpin message" })).toBeVisible()

  // Back at the bottom, the pinned list brings the message into view and marks it.
  await log.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(target).not.toBeInViewport()
  await pinnedButton.click()
  const list = page.getByRole("dialog", { name: "Pinned messages" })
  const entry = list.getByRole("listitem")
  await expect(entry).toHaveCount(1)
  await expect(entry).toContainText("Release checklist lives in the wiki")
  await expect(entry).toContainText("Pinned by Ada Lovelace")
  await entry.getByRole("button", { name: /Release checklist/ }).click()
  await expect(list).toBeHidden()
  await expect(target).toBeInViewport()
  await expect(target).toHaveClass(/(^|\s)bg-warning\/10(\s|$)/)
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/${channel.id}$`))

  await pinnedButton.click()
  await list.getByRole("button", { name: "Unpin message" }).click()
  await expect(list).toContainText("No pinned messages.")
  await expect(target).not.toHaveAccessibleName(/, pinned$/)
  await expect(target).not.toContainText("Pinned by")
  await page.keyboard.press("Escape")
  await expect(list).toBeHidden()
  await expect(pinnedButton).toHaveCount(0)
})

test("a pin by someone else shows up live, and so does its removal", async ({ page, browser }) => {
  const { slug, workspaceId, graceId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(page, workspaceId, {
    name: "ops",
    memberIds: [graceId],
  })
  const seeded = await postMessageViaApi(page, channel.id, "Rollback steps are in the runbook")

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  await expectChatConnected(page, "Ada Lovelace")
  const target = message(messageLog(page, "#ops"), "Ada Lovelace", "Rollback steps")
  await expect(target).toBeVisible()
  const pinnedButton = page.getByRole("button", { name: /^Pinned messages/ })
  await expect(pinnedButton).toHaveCount(0)

  await pinViaApi(grace, seeded.id, true)
  await expect(target).toContainText("Pinned by Grace Hopper")
  await expect(target).toHaveAccessibleName(/, pinned$/)
  await expect(pinnedButton).toHaveAccessibleName("Pinned messages (1)")

  await pinViaApi(grace, seeded.id, false)
  await expect(target).not.toContainText("Pinned by")
  await expect(target).not.toHaveAccessibleName(/, pinned$/)
  await expect(pinnedButton).toHaveCount(0)
})
