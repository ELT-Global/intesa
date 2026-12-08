import { expect, type Page, test } from "@playwright/test"
import { createWorkspace, signIn, uniqueEmail, uniqueName } from "../support/auth"
import {
  channelLink,
  chatNavLink,
  chatPair,
  chatSidebar,
  composer,
  createChannelViaApi,
  expectChatConnected,
  expectComposerText,
  expectLiveComposer,
  message,
  messageLog,
  messagesViaApi,
  postMessageViaApi,
} from "../support/chat"
import { createProject, createTaskViaApi, workspaceIdBySlug } from "../support/projects"

async function adaWorkspace(page: Page) {
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada Lovelace" })
  const slug = await createWorkspace(page, uniqueName())
  return { slug, workspaceId: await workspaceIdBySlug(page, slug) }
}

test("creates a public channel, sends Markdown, then edits and deletes the message", async ({
  page,
}) => {
  const { slug } = await adaWorkspace(page)
  await chatNavLink(page).click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat$`))
  await expect(page.getByRole("heading", { name: "Pick a conversation." })).toBeVisible()

  await chatSidebar(page).getByRole("button", { name: "Create channel" }).click()
  const dialog = page.getByRole("dialog", { name: "Create a channel" })
  await dialog.getByLabel("Name", { exact: true }).fill("Launch Room")
  // The name is normalised as it is typed.
  await expect(dialog.getByText("#launch-room", { exact: true })).toBeVisible()
  await expect(
    dialog.getByRole("group", { name: "Visibility" }).getByRole("button", { name: "Public" }),
  ).toHaveAttribute("aria-pressed", "true")
  await dialog.getByRole("button", { name: "Create channel" }).click()
  await expect(dialog).toBeHidden()

  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/[^/?]+$`))
  await expect(page.getByRole("heading", { name: "launch-room", exact: true })).toBeVisible()
  await expect(channelLink(page, "launch-room")).toHaveAttribute("aria-current", "page")

  const box = composer(page, "#launch-room")
  await expectLiveComposer(box)
  await box.fill("**Ship it** with `bun run build`\n\n- first item\n- second item")
  // Enter on a list item continues the list, on the empty item ends it, and then sends.
  await box.press("Enter")
  await box.press("Enter")
  await expectComposerText(box, "**Ship it** with `bun run build`\n\n- first item\n- second item\n")
  await box.press("Enter")
  await expectComposerText(box, "")

  const log = messageLog(page, "#launch-room")
  const sent = message(log, "Ada Lovelace", "Ship it")
  await expect(sent.getByRole("strong")).toHaveText("Ship it")
  await expect(sent.getByRole("code")).toHaveText("bun run build")
  await expect(sent.getByRole("listitem")).toHaveText(["first item", "second item"])
  await expect(sent).not.toContainText("**")
  await expect(sent).not.toContainText("(edited)")

  // Up arrow in the empty box edits your last message.
  await box.press("ArrowUp")
  const edit = page.getByRole("textbox", { name: "Edit message" })
  await expect(edit).toBeFocused()
  await expectComposerText(edit, "**Ship it** with `bun run build`\n\n- first item\n- second item")
  await edit.fill("**Shipped** with `bun run build`")
  await edit.press("Enter")
  await expect(edit).toBeHidden()
  const edited = message(log, "Ada Lovelace", "Shipped")
  await expect(edited).toContainText("(edited)")
  await expect(edited.getByRole("strong")).toHaveText("Shipped")
  await expect(edited.getByRole("listitem")).toHaveCount(0)

  // The hover action opens the editor too; Escape leaves the message as it was.
  await edited.hover()
  await edited.getByRole("button", { name: "Edit message" }).click()
  await expect(edit).toBeFocused()
  await edit.press("Escape")
  await expect(edit).toBeHidden()
  await expect(edited).toContainText("Shipped")

  await edited.hover()
  await edited.getByRole("button", { name: "Delete message" }).click()
  const confirm = page.getByRole("dialog", { name: "Delete message" })
  await confirm.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(log.getByRole("article")).toHaveCount(0)
})

test("mentions a member and references a task picked from the suggestions", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, grace } = await chatPair(page, browser)
  await grace.context().close()
  const project = await createProject(page, workspaceId, uniqueName("Web"))
  const task = await createTaskViaApi(page, project.id, { title: "Fix login redirect" })
  const channel = await createChannelViaApi(page, workspaceId, { name: "general" })

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, "#general")
  await box.pressSequentially("Hey @gra")
  const people = page.getByRole("listbox", { name: "People" })
  await expect(people.getByRole("option")).toHaveCount(1)
  await people.getByRole("option", { name: /Grace Hopper/ }).click()
  await expectComposerText(box, "Hey @Grace Hopper ")

  await box.pressSequentially("please look at #login")
  await expect(people).toBeHidden()
  const tasks = page.getByRole("listbox", { name: "Tasks" })
  await tasks.getByRole("option", { name: /Fix login redirect/ }).click()
  await expect(tasks).toBeHidden()
  await expectComposerText(box, `Hey @Grace Hopper please look at ${task.key} `)
  await box.press("Enter")

  const sent = message(messageLog(page, "#general"), "Ada Lovelace", "please look at")
  await expect(sent.getByText("@Grace Hopper", { exact: true })).toBeVisible()
  const chip = sent.getByRole("link", { name: new RegExp(`${task.key}.*Fix login redirect`) })
  await expect(chip).toBeVisible()
  await expect(sent).not.toContainText("<@")

  await chip.click()
  await expect(page).toHaveURL(
    new RegExp(`/w/${slug}/projects/${project.id}[^?]*\\?task=${task.id}`),
  )
  await expect(page.getByRole("dialog")).toBeVisible()
})

test("picking a mention closes the suggestions, so Enter sends the message", async ({
  page,
  browser,
}) => {
  // "@Grace Hopper " still reads as a query matching her; the pick must close the list anyway.
  const { slug, workspaceId, grace } = await chatPair(page, browser)
  await grace.context().close()
  const channel = await createChannelViaApi(page, workspaceId, { name: "general" })

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, "#general")
  await box.pressSequentially("Thanks @gra")
  const people = page.getByRole("listbox", { name: "People" })
  await people.getByRole("option", { name: /Grace Hopper/ }).click()
  await expect(people).toBeHidden({ timeout: 2000 })
  await box.press("Enter")
  await expectComposerText(box, "", { timeout: 2000 })
  await expect(
    message(messageLog(page, "#general"), "Ada Lovelace", "Thanks").getByText("@Grace Hopper"),
  ).toBeVisible({ timeout: 2000 })
})

test("search highlights matches across conversations and opens the one picked", async ({
  page,
}) => {
  const { slug, workspaceId } = await adaWorkspace(page)
  const design = await createChannelViaApi(page, workspaceId, { name: "design" })
  const random = await createChannelViaApi(page, workspaceId, { name: "random" })
  await postMessageViaApi(page, design.id, "The pineapple palette is ready for review")
  // Enough later messages that the match is not in the newest page of the conversation.
  for (let i = 1; i <= 60; i++) await postMessageViaApi(page, design.id, `Filler message ${i}`)
  await postMessageViaApi(page, random.id, "Who ordered the pineapple pizza?")

  await page.goto(`/w/${slug}/chat`)
  await chatSidebar(page).getByRole("searchbox", { name: "Search chat" }).fill("pineapple")
  const results = page.getByRole("region", { name: "Search results" })
  // Newest first.
  await expect(results.getByRole("listitem")).toHaveText([/ordered the/, /palette is ready/])
  await expect(results.locator("mark")).toHaveText(["pineapple", "pineapple"])
  await expect(results.getByRole("listitem").first()).toContainText("random")
  await expect(results.getByRole("listitem").last()).toContainText("design")

  await results.getByRole("button", { name: /palette is ready/ }).click()
  await expect(results).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/${design.id}$`))
  const log = messageLog(page, "#design")
  await expect(message(log, "Ada Lovelace", "The pineapple palette")).toBeInViewport()

  // Closing a search puts the open conversation back.
  await chatSidebar(page).getByRole("searchbox", { name: "Search chat" }).fill("pizza")
  await expect(results.getByRole("listitem")).toHaveText([/pineapple pizza/])
  await results.getByRole("button", { name: "Close search" }).click()
  await expect(results).toBeHidden()
  await expect(log).toBeVisible()
})

test("a message that fails to send waits as Not sent and is delivered once on Retry", async ({
  page,
}) => {
  const { slug, workspaceId } = await adaWorkspace(page)
  const channel = await createChannelViaApi(page, workspaceId, { name: "ops" })
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  await expectChatConnected(page, "Ada Lovelace")

  const sends = (url: URL) => url.pathname === `/api/chat/channels/${channel.id}/messages`
  await page.route(sends, (route) =>
    route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback(),
  )
  await composer(page, "#ops").fill("Saved for later")
  await composer(page, "#ops").press("Enter")

  const log = messageLog(page, "#ops")
  const pending = message(log, "Ada Lovelace", "Saved for later")
  await expect(pending.getByRole("status")).toHaveText("Not sent")
  await expect(pending.getByRole("button", { name: "Edit message" })).toHaveCount(0)

  await page.unroute(sends)
  await pending.getByRole("button", { name: "Retry" }).click()
  await expect(pending.getByRole("status")).toHaveCount(0)
  await expect(pending.getByRole("button", { name: "Retry" })).toHaveCount(0)
  await expect(message(log, "Ada Lovelace", "Saved for later")).toHaveCount(1)
  // Sent, so it can now be edited.
  await pending.hover()
  await expect(pending.getByRole("button", { name: "Edit message" })).toBeVisible()

  const stored = await messagesViaApi(page, channel.id)
  expect(stored.filter((m) => m.body === "Saved for later")).toHaveLength(1)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test("shows the conversation list, then one conversation with a way back", async ({ page }) => {
    const { slug, workspaceId } = await adaWorkspace(page)
    await createChannelViaApi(page, workspaceId, { name: "mobile-room" })

    await page.goto(`/w/${slug}/chat`)
    const sidebar = chatSidebar(page)
    await expect(sidebar).toBeVisible()
    await expect(page.getByRole("heading", { name: "Pick a conversation." })).toBeHidden()

    await channelLink(page, "mobile-room").click()
    const log = messageLog(page, "#mobile-room")
    await expect(log).toBeVisible()
    await expect(page.getByRole("heading", { name: "mobile-room", exact: true })).toBeVisible()
    await expect(sidebar).toBeHidden()

    await page.getByRole("link", { name: "Back to conversations" }).click()
    await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat$`))
    await expect(sidebar).toBeVisible()
    await expect(log).toBeHidden()
  })
})
