import { expect, type Locator, test } from "@playwright/test"
import { uniqueEmail } from "../support/auth"
import {
  channelLink,
  chatNavLink,
  chatPair,
  chatPopup,
  chatSidebar,
  composer,
  createChannelViaApi,
  expectChatConnected,
  message,
  messageLog,
  popupLog,
  postMessageViaApi,
} from "../support/chat"
import { addMember, pageAs } from "../support/members"
import { style, tokenValue } from "../support/styles"

/** Whether `a` comes before `b` in the document. */
async function precedes(a: Locator, b: Locator): Promise<boolean> {
  const other = await b.elementHandle()
  return a.evaluate(
    (first, second) =>
      Boolean(second && first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING),
    other,
  )
}

test("messages and typing reach the other person live", async ({ page, browser }) => {
  const { slug, workspaceId, graceId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(page, workspaceId, {
    name: "release",
    memberIds: [graceId],
  })

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  await grace.goto(`/w/${slug}/chat/${channel.id}`)
  await expectChatConnected(page, "Ada Lovelace")
  await expectChatConnected(grace, "Grace Hopper")

  const typing = page.getByText("Grace Hopper is typing…", { exact: true })
  await expect(typing).toBeHidden()
  await composer(grace, "#release").pressSequentially("Deploying now")
  await expect(typing).toBeVisible()

  await composer(grace, "#release").press("Enter")
  await expect(message(messageLog(page, "#release"), "Grace Hopper", "Deploying now")).toBeVisible()
  // Sending ends the typing notice.
  await expect(typing).toBeHidden()

  await composer(page, "#release").fill("Thanks, watching the graphs")
  await composer(page, "#release").press("Enter")
  await expect(
    message(messageLog(grace, "#release"), "Ada Lovelace", "watching the graphs"),
  ).toBeVisible()
})

test("a direct message elsewhere shows a toast and the Chat badge until it is opened", async ({
  page,
  browser,
}) => {
  const { slug, grace } = await chatPair(page, browser)

  await page.goto(`/w/${slug}/chat`)
  await expectChatConnected(page, "Ada Lovelace")
  // Away from chat, in the same tab: the socket stays open.
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Home" })
    .click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/home$`))
  await expect(chatNavLink(page)).toHaveAccessibleName("Chat")

  await grace.goto(`/w/${slug}/chat`)
  await chatSidebar(grace).getByRole("button", { name: "Ada Lovelace", exact: true }).click()
  await composer(grace, "Ada Lovelace").fill("Got a minute for the **budget**?")
  await composer(grace, "Ada Lovelace").press("Enter")
  await expect(
    message(messageLog(grace, "Ada Lovelace"), "Grace Hopper", "Got a minute"),
  ).toBeVisible()

  const toast = page
    .getByRole("region", { name: "Notifications" })
    .getByRole("status")
    .filter({ hasText: "Grace Hopper" })
  await expect(toast).toContainText("Got a minute for the budget?")
  await expect(chatNavLink(page)).toHaveAccessibleName(/1 unread/)

  // Away from chat the toast opens a popup, which reads the conversation in place.
  await toast.getByRole("button", { name: /Grace Hopper/ }).click()
  await expect(toast).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/home$`))
  const popup = chatPopup(page, "Chat with Grace Hopper")
  await expect(
    message(popupLog(popup, "Grace Hopper"), "Grace Hopper", "Got a minute"),
  ).toBeVisible()
  await expect(chatNavLink(page)).toHaveAccessibleName("Chat")

  await popup.getByRole("button", { name: "Open in chat" }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/[^/?]+$`))
  await expect(
    message(messageLog(page, "Grace Hopper"), "Grace Hopper", "Got a minute"),
  ).toBeVisible()
  await expect(
    chatSidebar(page).getByRole("button", { name: "Grace Hopper", exact: true }),
  ).toHaveAttribute("aria-current", "page")
})

test("private channels are invite-only; a member can invite but not delete", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, grace } = await chatPair(page, browser)
  const hedyEmail = uniqueEmail("hedy")
  await (await pageAs(browser, hedyEmail, "Hedy Lamarr")).context().close()
  await addMember(page, workspaceId, hedyEmail)
  await createChannelViaApi(page, workspaceId, { name: "town-square" })

  // Ada creates the private channel through the dialog.
  await page.goto(`/w/${slug}/chat`)
  await chatSidebar(page).getByRole("button", { name: "Create channel" }).click()
  const create = page.getByRole("dialog", { name: "Create a channel" })
  await create.getByLabel("Name", { exact: true }).fill("Secret Plans")
  const visibility = create.getByRole("group", { name: "Visibility" })
  await visibility.getByRole("button", { name: "Private" }).click()
  await expect(visibility.getByRole("button", { name: "Private" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await create.getByRole("button", { name: "Create channel" }).click()
  await expect(page.getByRole("heading", { name: "secret-plans", exact: true })).toBeVisible()
  const url = page.url()

  // Grace cannot find it or open it.
  await grace.goto(`/w/${slug}/chat`)
  await chatSidebar(grace).getByRole("button", { name: "Browse channels" }).click()
  const browse = grace.getByRole("dialog", { name: "Browse channels" })
  await expect(browse.getByRole("button", { name: "Join #town-square" })).toBeVisible()
  await expect(browse).not.toContainText("secret-plans")
  await grace.keyboard.press("Escape")
  await expect(browse).toBeHidden()

  await grace.goto(url)
  await expect(grace.getByText("This conversation is not available.")).toBeVisible()
  await expectChatConnected(grace, "Grace Hopper")

  // Ada invites her from the Members dialog.
  await page.getByRole("button", { name: "Members", exact: true }).click()
  const members = page.getByRole("dialog", { name: "Members of #secret-plans" })
  await members.getByRole("checkbox", { name: /Grace Hopper/ }).check()
  await members.getByRole("button", { name: "Add to channel" }).click()
  await expect(
    members.getByRole("list", { name: "Channel members" }).getByRole("listitem"),
  ).toHaveCount(2)
  await expect(members.getByRole("button", { name: "Remove Grace Hopper" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(members).toBeHidden()

  // Grace's open page turns into the channel without a reload, and she can post.
  await expect(grace.getByRole("heading", { name: "secret-plans", exact: true })).toBeVisible()
  await expect(channelLink(grace, "secret-plans")).toBeVisible()
  await composer(grace, "#secret-plans").fill("Count me in")
  await composer(grace, "#secret-plans").press("Enter")
  await expect(
    message(messageLog(page, "#secret-plans"), "Grace Hopper", "Count me in"),
  ).toBeVisible()

  // Only the creator (or an owner) manages the channel.
  await grace.getByRole("button", { name: "Channel options" }).click()
  await expect(grace.getByRole("menuitem", { name: "Leave channel" })).toBeVisible()
  await expect(grace.getByRole("menuitem", { name: "Delete channel" })).toHaveCount(0)
  await expect(grace.getByRole("menuitem", { name: "Edit channel" })).toHaveCount(0)
  await grace.keyboard.press("Escape")
  await expect(grace.getByRole("menu")).toBeHidden()

  // ...but any member can invite.
  await grace.getByRole("button", { name: "Members", exact: true }).click()
  const graceMembers = grace.getByRole("dialog", { name: "Members of #secret-plans" })
  await expect(graceMembers.getByRole("button", { name: /^Remove / })).toHaveCount(0)
  await graceMembers.getByRole("checkbox", { name: /Hedy Lamarr/ }).check()
  await graceMembers.getByRole("button", { name: "Add to channel" }).click()
  await expect(graceMembers.getByRole("list", { name: "Channel members" })).toContainText(
    "Hedy Lamarr",
  )
})

test("a public channel can be read before joining; joining opens the composer", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, grace } = await chatPair(page, browser)
  const announcements = await createChannelViaApi(page, workspaceId, { name: "announcements" })
  await createChannelViaApi(page, workspaceId, { name: "help-desk" })
  await postMessageViaApi(page, announcements.id, "Welcome aboard, everyone")

  // Joining from the directory.
  await grace.goto(`/w/${slug}/chat`)
  await chatSidebar(grace).getByRole("button", { name: "Browse channels" }).click()
  const browse = grace.getByRole("dialog", { name: "Browse channels" })
  await expect(browse.getByRole("button", { name: "Join #announcements" })).toBeVisible()
  await browse.getByRole("button", { name: "Join #help-desk" }).click()
  await expect(browse).toBeHidden()
  await expect(grace.getByRole("heading", { name: "help-desk", exact: true })).toBeVisible()
  await expect(composer(grace, "#help-desk")).toBeVisible()
  await expect(channelLink(grace, "help-desk")).toBeVisible()

  // Reading a channel she has not joined.
  await page.goto(`/w/${slug}/chat/${announcements.id}`)
  await grace.goto(`/w/${slug}/chat/${announcements.id}`)
  const log = messageLog(grace, "#announcements")
  await expect(message(log, "Ada Lovelace", "Welcome aboard")).toBeVisible()
  await expect(composer(grace, "#announcements")).toHaveCount(0)
  await expect(channelLink(grace, "announcements")).toHaveCount(0)

  await grace.getByRole("button", { name: "Join channel" }).click()
  await expect(grace.getByRole("button", { name: "Join channel" })).toHaveCount(0)
  await expect(channelLink(grace, "announcements")).toBeVisible()
  await composer(grace, "#announcements").fill("Glad to be here")
  await composer(grace, "#announcements").press("Enter")
  await expect(message(log, "Grace Hopper", "Glad to be here")).toBeVisible()
  await expect(
    message(messageLog(page, "#announcements"), "Grace Hopper", "Glad to be here"),
  ).toBeVisible()
})

test("deleting a channel removes it for a member who has it open", async ({ page, browser }) => {
  const { slug, workspaceId, graceId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(page, workspaceId, {
    name: "short-lived",
    memberIds: [graceId],
  })

  await page.goto(`/w/${slug}/chat/${channel.id}`)
  await grace.goto(`/w/${slug}/chat/${channel.id}`)
  await expect(messageLog(grace, "#short-lived")).toBeVisible()
  await expectChatConnected(grace, "Grace Hopper")

  await page.getByRole("button", { name: "Channel options" }).click()
  await page.getByRole("menuitem", { name: "Delete channel" }).click()
  const confirm = page.getByRole("dialog", { name: "Delete #short-lived" })
  await confirm.getByRole("button", { name: "Delete channel" }).click()
  await expect(confirm).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat$`))
  await expect(page.getByRole("heading", { name: "Pick a conversation." })).toBeVisible()
  await expect(channelLink(page, "short-lived")).toHaveCount(0)

  await expect(grace).toHaveURL(new RegExp(`/w/${slug}/chat$`))
  await expect(grace.getByRole("heading", { name: "Pick a conversation." })).toBeVisible()
  await expect(channelLink(grace, "short-lived")).toHaveCount(0)
})

test("unread messages are counted until the channel is opened, below a New divider", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, graceId, grace } = await chatPair(page, browser)
  const channel = await createChannelViaApi(page, workspaceId, {
    name: "standup",
    memberIds: [graceId],
  })
  await postMessageViaApi(page, channel.id, "Morning all")
  await postMessageViaApi(grace, channel.id, "First update")
  await postMessageViaApi(grace, channel.id, "Second update")

  await page.goto(`/w/${slug}/chat`)
  const row = channelLink(page, "standup")
  await expect(row).toHaveAccessibleName(/2 unread/)
  expect(await style(row.getByText("standup", { exact: true }), "font-weight")).toBe("600")
  // Channel chatter alone shows only a dot on Chat.
  await expect(chatNavLink(page)).toHaveAccessibleName(/New messages/)

  // A mention turns it into a red count, live.
  await expectChatConnected(page, "Ada Lovelace")
  await postMessageViaApi(grace, channel.id, `<@${adaId}> can you review?`)
  await expect(row).toHaveAccessibleName(/1 unread mentions/)
  await expect(chatNavLink(page)).toHaveAccessibleName(/1 unread/)
  const pill = row.locator("span").filter({ hasText: /^1 unread mentions$/ })
  expect(await style(pill, "background-color")).toBe(
    await tokenValue(page, "--destructive", "backgroundColor"),
  )

  await row.click()
  const log = messageLog(page, "#standup")
  const divider = log.getByText("New", { exact: true })
  await expect(divider).toBeVisible()
  const read = message(log, "Ada Lovelace", "Morning all")
  const firstUnread = message(log, "Grace Hopper", "First update")
  expect(await precedes(read, divider)).toBe(true)
  expect(await precedes(divider, firstUnread)).toBe(true)

  await expect(chatNavLink(page)).toHaveAccessibleName("Chat")
  await expect(row).not.toHaveAccessibleName(/unread/)
  // The read position is stored, not just shown.
  await page.reload()
  await expect(channelLink(page, "standup")).toBeVisible()
  await expect(channelLink(page, "standup")).not.toHaveAccessibleName(/unread/)
  await expect(chatNavLink(page)).toHaveAccessibleName("Chat")
})
