import { expect, test } from "@playwright/test"
import {
  chatNavLink,
  chatPair,
  chatPopup,
  chatToast,
  composer,
  composerText,
  connectAndLeaveChat,
  createChannelViaApi,
  expectComposerText,
  message,
  messageLog,
  messagesViaApi,
  openDirectViaApi,
  popupComposer,
  popupLog,
  postMessageViaApi,
} from "../support/chat"

test("a direct message toast opens a popup that answers, collapses, comes back up and closes", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, grace } = await chatPair(page, browser)
  const direct = await openDirectViaApi(grace, workspaceId, adaId)
  await connectAndLeaveChat(page, slug)

  await postMessageViaApi(grace, direct.id, "Lunch at noon?")
  await chatToast(page, "Grace Hopper")
    .getByRole("button", { name: /Grace Hopper/ })
    .click()

  // A popup, not a trip to the chat page.
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/home$`))
  const popup = chatPopup(page, "Chat with Grace Hopper")
  const log = popupLog(popup, "Grace Hopper")
  await expect(message(log, "Grace Hopper", "Lunch at noon?")).toBeVisible()
  const box = popupComposer(popup, "Grace Hopper")
  await expect(box).toBeFocused()
  await page.keyboard.type("Sounds good")
  await page.keyboard.press("Enter")
  await expect(message(log, "Ada Lovelace", "Sounds good")).toBeVisible()
  await expect
    .poll(async () => (await messagesViaApi(grace, direct.id)).map((m) => m.body))
    .toContain("Sounds good")

  // Collapsed: only the header bar is left on screen.
  await popup.getByRole("button", { name: "Collapse" }).click()
  await expect(popup).toHaveAttribute("data-collapsed", "true")
  await expect(log).not.toBeInViewport()
  await expect(popup.getByRole("button", { name: "Expand" })).toBeInViewport()
  const viewportHeight = page.viewportSize()?.height ?? 0
  await expect
    .poll(async () => viewportHeight - ((await popup.boundingBox())?.y ?? 0))
    .toBeLessThanOrEqual(41)

  // A direct message brings it back up, without a toast on top of it.
  await postMessageViaApi(grace, direct.id, "Actually, 12:30")
  await expect(popup).not.toHaveAttribute("data-collapsed")
  await expect(message(log, "Grace Hopper", "12:30")).toBeInViewport()
  await expect(chatToast(page, "Grace Hopper")).toHaveCount(0)

  // Escape inside it collapses it; the header toggles it back.
  await box.click()
  await page.keyboard.press("Escape")
  await expect(popup).toHaveAttribute("data-collapsed", "true")
  await popup.getByRole("button", { name: /Grace Hopper/ }).click()
  await expect(popup).not.toHaveAttribute("data-collapsed")

  await popup.getByRole("button", { name: "Close" }).click()
  await expect(popup).toHaveCount(0)
})

test("a collapsed channel popup stays down for chatter, with an effect, and comes up for a mention", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(grace, workspaceId, {
    name: "launch",
    memberIds: [adaId],
  })
  await connectAndLeaveChat(page, slug)

  await postMessageViaApi(grace, channel.id, `<@${adaId}> launch checklist is ready`)
  await chatToast(page, "Grace Hopper in #launch")
    .getByRole("button", { name: /Grace Hopper in #launch/ })
    .click()
  const popup = chatPopup(page, "#launch chat")
  const log = popupLog(popup, "#launch")
  await expect(message(log, "Grace Hopper", "checklist is ready")).toBeVisible()
  // Read in the popup.
  await expect(chatNavLink(page)).toHaveAccessibleName("Chat")

  await popup.getByRole("button", { name: "Collapse" }).click()
  await expect(popup).toHaveAttribute("data-collapsed", "true")
  await expect(popup).not.toHaveAttribute("data-attention")

  // Chatter without a mention: still collapsed, but the header asks for attention each time.
  await postMessageViaApi(grace, channel.id, "T-minus ten")
  await expect(popup).toHaveAttribute("data-attention", "1")
  await expect(popup).toHaveAttribute("data-collapsed", "true")
  await expect(popup.getByRole("button", { name: /^launch/ })).toContainText("1")
  await postMessageViaApi(grace, channel.id, "T-minus five")
  await expect(popup).toHaveAttribute("data-attention", "2")
  await expect(popup).toHaveAttribute("data-collapsed", "true")
  await expect(chatToast(page, "#launch")).toHaveCount(0)

  // A mention brings it up, and the attention effect is done.
  await postMessageViaApi(grace, channel.id, `<@${adaId}> go for launch?`)
  await expect(popup).not.toHaveAttribute("data-collapsed")
  await expect(popup).not.toHaveAttribute("data-attention")
  await expect(message(log, "Grace Hopper", "go for launch?")).toBeInViewport()
})

test("popups keep their state across a reload and step aside on the chat page", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, grace } = await chatPair(page, browser)
  const direct = await openDirectViaApi(grace, workspaceId, adaId)
  const channel = await createChannelViaApi(grace, workspaceId, {
    name: "ops",
    memberIds: [adaId],
  })
  await connectAndLeaveChat(page, slug)

  await postMessageViaApi(grace, channel.id, `<@${adaId}> pager is yours this week`)
  await chatToast(page, "Grace Hopper in #ops").getByRole("button").first().click()
  const ops = chatPopup(page, "#ops chat")
  await expect(message(popupLog(ops, "#ops"), "Grace Hopper", "pager")).toBeVisible()
  await ops.getByRole("button", { name: "Collapse" }).click()

  await postMessageViaApi(grace, direct.id, "Coffee?")
  await chatToast(page, "Coffee?")
    .getByRole("button", { name: /^Grace Hopper/ })
    .click()
  const dm = chatPopup(page, "Chat with Grace Hopper")
  await expect(message(popupLog(dm, "Grace Hopper"), "Grace Hopper", "Coffee?")).toBeVisible()
  // Side by side, the newest in the corner.
  const [dmBox, opsBox] = [await dm.boundingBox(), await ops.boundingBox()]
  expect(dmBox && opsBox && dmBox.x > opsBox.x).toBe(true)

  await page.reload()
  await expect(ops).toHaveAttribute("data-collapsed", "true")
  await expect(dm).toBeVisible()
  await expect(dm).not.toHaveAttribute("data-collapsed")

  // Into the full conversation: that popup goes, and the dock hides on the chat page.
  await dm.getByRole("button", { name: "Open in chat" }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/${direct.id}$`))
  await expect(message(messageLog(page, "Grace Hopper"), "Grace Hopper", "Coffee?")).toBeVisible()
  await expect(ops).toHaveCount(0)
  await expect(dm).toHaveCount(0)

  // Back elsewhere, the rest of the dock returns as it was.
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Home" })
    .click()
  await expect(ops).toHaveAttribute("data-collapsed", "true")
  await expect(dm).toHaveCount(0)
})

test("on the chat page, typing with nothing focused goes to the message box", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, graceId } = await chatPair(page, browser)
  const channel = await createChannelViaApi(page, workspaceId, {
    name: "design",
    memberIds: [graceId],
  })
  await postMessageViaApi(page, channel.id, "Palette options are in the doc")

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const log = messageLog(page, "#design")
  const box = composer(page, "#design")
  await expect(message(log, "Ada Lovelace", "Palette options")).toBeVisible()

  // A click on empty space in the conversation takes focus away from the box…
  await log.click({ position: { x: 40, y: 20 } })
  await expect(box).not.toBeFocused()
  // …and typing still lands there, every character of it.
  await page.keyboard.type("Hi there")
  await expect(box).toBeFocused()
  await expectComposerText(box, "Hi there")

  // With text selected (to copy it), keys are left alone.
  await message(log, "Ada Lovelace", "Palette options").getByText("Palette options").click({
    clickCount: 3,
  })
  await expect(box).not.toBeFocused()
  await page.keyboard.type("zz")
  await expect(box).not.toBeFocused()
  expect(await composerText(box)).toBe("Hi there")
})

test("the button beside Chat in the sidebar opens a conversation in a popup without leaving the page", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(grace, workspaceId, {
    name: "launch",
    memberIds: [adaId],
  })
  const direct = await openDirectViaApi(grace, workspaceId, adaId)
  await postMessageViaApi(grace, channel.id, "Staging is green.")
  await postMessageViaApi(grace, direct.id, "Got a minute?")
  await page.goto(`/w/${slug}/home`)

  const opener = page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Open a chat popup" })
  await opener.click()
  const menu = page.getByRole("menu")
  // Unread first, the latest on top.
  await expect(menu.getByRole("menuitem")).toHaveText([
    // The avatar's initials come first.
    /^GHGrace Hopper\s*1/,
    /^launch\s*1/,
    "All conversations",
  ])
  await menu.getByRole("menuitem", { name: /^launch/ }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${slug}/home$`))
  const popup = chatPopup(page, "#launch chat")
  await expect(
    message(popupLog(popup, "#launch"), "Grace Hopper", "Staging is green."),
  ).toBeVisible()
  await expect(popupComposer(popup, "#launch")).toBeFocused()

  // On the chat page, where popups step aside, it opens the conversation there.
  await page.goto(`/w/${slug}/chat`)
  await opener.click()
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /^Grace Hopper/ })
    .click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/${direct.id}$`))
  await expect(
    message(messageLog(page, "Grace Hopper"), "Grace Hopper", "Got a minute?"),
  ).toBeVisible()
})
