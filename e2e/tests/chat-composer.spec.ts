import { expect, type Page, test } from "@playwright/test"
import { createWorkspace, signIn, uniqueEmail, uniqueName } from "../support/auth"
import {
  chatPair,
  composer,
  createChannelViaApi,
  expectComposerText,
  expectLiveComposer,
  message,
  messageLog,
} from "../support/chat"
import { workspaceIdBySlug } from "../support/projects"

// The message box is the live Markdown editor: Markdown renders as it is typed, and Enter
// sends except where a new line is clearly meant (a list, a code block).

async function openChannel(page: Page, name: string) {
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada Lovelace" })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  const channel = await createChannelViaApi(page, workspaceId, { name })
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, `#${name}`)
  await expectLiveComposer(box)
  await box.click()
  return box
}

test("renders Markdown as it is typed; Enter continues a list, ends it, then sends", async ({
  page,
}) => {
  const box = await openChannel(page, "notes")
  const log = messageLog(page, "#notes")

  await page.keyboard.type("Ship **bold** now")
  // With the caret past it, the bold shows as bold and its markers are hidden.
  await expect(box.locator(".cm-lp-strong")).toHaveText("bold")
  await expect(box).not.toContainText("**")

  // Shift+Enter adds a line instead of sending.
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("- one")
  await page.keyboard.press("Enter")
  await page.keyboard.type("two")
  await expectComposerText(box, "Ship **bold** now\n\n- one\n- two")

  // Enter on a filled item starts the next one; on the empty item it ends the list.
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await expectComposerText(box, "Ship **bold** now\n\n- one\n- two\n")
  await expect(log.getByRole("article")).toHaveCount(0)

  // Out of the list, Enter sends and the box is cleared.
  await page.keyboard.press("Enter")
  await expectComposerText(box, "")
  const sent = message(log, "Ada Lovelace", "Ship")
  await expect(sent.getByRole("strong")).toHaveText("bold")
  await expect(sent.getByRole("listitem")).toHaveText(["one", "two"])
  await expect(sent).not.toContainText("**")
})

test("Enter in a code block adds a line; from its closing fence it sends", async ({ page }) => {
  const box = await openChannel(page, "code")
  const log = messageLog(page, "#code")

  // Enter after an opening fence closes the block and puts the caret inside it.
  await page.keyboard.type("```")
  await page.keyboard.press("Enter")
  await page.keyboard.type("const a = 1")
  await page.keyboard.press("Enter")
  await page.keyboard.type("const b = 2")
  await expectComposerText(box, "```\nconst a = 1\nconst b = 2\n```")
  await expect(log.getByRole("article")).toHaveCount(0)

  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await expectComposerText(box, "")
  const sent = message(log, "Ada Lovelace", "const a = 1")
  await expect(sent.locator("pre")).toContainText("const b = 2")
})

test("a picked person shows as a mention chip in the box and in the message", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, grace } = await chatPair(page, browser)
  await grace.context().close()
  const channel = await createChannelViaApi(page, workspaceId, { name: "general" })
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, "#general")
  await expectLiveComposer(box)
  await box.click()

  await page.keyboard.type("Thanks @gra")
  const people = page.getByRole("listbox", { name: "People" })
  await expect(people.getByRole("option")).toHaveCount(1)
  // The box announces the list it drives and the highlighted option.
  await expect(box).toHaveAttribute("aria-controls", (await people.getAttribute("id")) ?? "")
  await expect(box).toHaveAttribute("aria-activedescendant", /.+/)

  await page.keyboard.press("Enter")
  await expect(people).toBeHidden()
  await expect(box).not.toHaveAttribute("aria-controls")
  await expectComposerText(box, "Thanks @Grace Hopper ")
  await expect(box.locator(".cm-lp-mention")).toHaveText("@Grace Hopper")

  await page.keyboard.type("for the review")
  await page.keyboard.press("Enter")
  await expectComposerText(box, "")
  const sent = message(messageLog(page, "#general"), "Ada Lovelace", "for the review")
  await expect(sent.getByText("@Grace Hopper", { exact: true })).toBeVisible()
  await expect(sent).not.toContainText("<@")
})
