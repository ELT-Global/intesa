import { expect, type Locator, type Page, test } from "@playwright/test"
import { createWorkspace, signIn, uniqueEmail, uniqueName } from "../support/auth"
import {
  type ChatFile,
  chatPair,
  chatSidebar,
  composer,
  createChannelViaApi,
  csvFile,
  expectChatConnected,
  expectComposerText,
  expectLiveComposer,
  message,
  messageLog,
  messagesViaApi,
  openDirectViaApi,
  pngFile,
  postFilesViaApi,
} from "../support/chat"
import { workspaceIdBySlug } from "../support/projects"

async function adaChannel(page: Page, name: string) {
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada Lovelace" })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  const channel = await createChannelViaApi(page, workspaceId, { name })
  return { slug, workspaceId, channel }
}

const chips = (page: Page) => page.getByRole("list", { name: "Attached files" })
const filePicker = (page: Page) => page.locator('input[type="file"]')
const sendButton = (page: Page) => page.getByRole("button", { name: "Send", exact: true })

/** Whether a picture has loaded (a broken one has no natural width). */
const loaded = (img: Locator) => img.evaluate((el: HTMLImageElement) => el.naturalWidth > 0)

type FileInPage = { name: string; type: string; base64: string }
const inPage = (file: ChatFile): FileInPage => ({
  name: file.name,
  type: file.mimeType,
  base64: file.buffer.toString("base64"),
})

/**
 * Sends a paste carrying `text` and `files` to `target`, the way a browser does. Returns whether
 * the page left the paste to the browser (did not cancel it).
 */
async function paste(target: Locator, clip: { text?: string; files?: ChatFile[] }) {
  return target.evaluate(
    (element, { text, files }) => {
      const transfer = new DataTransfer()
      if (text) transfer.setData("text/plain", text)
      for (const f of files) {
        const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))
        transfer.items.add(new File([bytes], f.name, { type: f.type }))
      }
      return element.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
      )
    },
    { text: clip.text, files: (clip.files ?? []).map(inPage) },
  )
}

/** A drag carrying `files`, built in the page so it holds real File objects. */
function filesTransfer(page: Page, files: ChatFile[]) {
  return page.evaluateHandle((specs) => {
    const transfer = new DataTransfer()
    for (const f of specs) {
      const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))
      transfer.items.add(new File([bytes], f.name, { type: f.type }))
    }
    return transfer
  }, files.map(inPage))
}

test("files picked with the paperclip upload as chips and go out with the message", async ({
  page,
}) => {
  const { slug, channel } = await adaChannel(page, "design")
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, "#design")
  await expect(sendButton(page)).toBeDisabled()

  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Attach files" }).click()
  await (await chooser).setFiles([pngFile("mockup.png"), csvFile("budget.csv")])
  await expect(chips(page).getByRole("listitem")).toHaveCount(2)
  await expect(chips(page).getByRole("button", { name: "Remove mockup.png" })).toBeVisible()
  await expect(chips(page).getByRole("button", { name: "Remove budget.csv" })).toBeVisible()
  // With the box empty, Send turns on only once both files are up.
  await expect(sendButton(page)).toBeEnabled()
  await expect(chips(page).getByRole("progressbar")).toHaveCount(0)

  await box.fill("Mockup and numbers for review")
  await box.press("Enter")
  await expectComposerText(box, "")
  await expect(chips(page)).toBeHidden()

  const log = messageLog(page, "#design")
  const sent = message(log, "Ada Lovelace", "Mockup and numbers")
  const view = sent.getByRole("list", { name: "Images" }).getByRole("button", {
    name: "View mockup.png",
  })
  await expect(view).toBeVisible()
  await expect.poll(() => loaded(view.getByRole("img", { name: "mockup.png" }))).toBe(true)
  const files = sent.getByRole("list", { name: "Files" })
  await expect(files.getByRole("link", { name: "budget.csv", exact: true })).toHaveAttribute(
    "href",
    /^\/api\/chat\/attachments\/[^/?]+\?download=1$/,
  )
  await expect(files.getByRole("link", { name: "Download budget.csv" })).toBeVisible()

  // A file alone is a message too.
  await filePicker(page).setInputFiles([csvFile("notes.csv")])
  await expect(sendButton(page)).toBeEnabled()
  await box.press("Enter")
  await expect(chips(page)).toBeHidden()
  const fileOnly = message(log, "Ada Lovelace", "notes.csv")
  await expect(fileOnly.getByRole("link", { name: "notes.csv", exact: true })).toBeVisible()
  await expect(log.getByRole("article")).toHaveCount(2)

  const stored = await messagesViaApi(page, channel.id)
  expect(stored.map((m) => m.body)).toEqual(["Mockup and numbers for review", ""])
})

test("a pasted image becomes a timestamped file; pasted text is left to the box", async ({
  page,
}) => {
  const { slug, channel } = await adaChannel(page, "shots")
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const box = composer(page, "#shots")
  // The editor inserts pasted text itself, so the pastes are checked against the live box.
  await expectLiveComposer(box)

  // Copying a spreadsheet range puts text and a picture of it on the clipboard: the text wins.
  await paste(box, { text: "Q1\t120", files: [pngFile("image.png")] })
  await paste(box, { text: " just words" })
  await expectComposerText(box, "Q1\t120 just words")
  await expect(chips(page)).toBeHidden()

  // A screenshot arrives as "image.png" and is named from the time it was pasted; it becomes a
  // file, and nothing is added to the text.
  expect(await paste(box, { files: [pngFile("image.png")] })).toBe(false)
  await expectComposerText(box, "Q1\t120 just words")
  const remove = chips(page).getByRole("button", { name: /^Remove / })
  await expect(remove).toHaveAccessibleName(/^Remove pasted-\d{4}-\d{2}-\d{2}-\d{4}\.png$/)
  const name = ((await remove.getAttribute("aria-label")) ?? "").replace(/^Remove /, "")
  await expect(sendButton(page)).toBeEnabled()

  await box.press("Enter")
  await expect(chips(page)).toBeHidden()
  await expect(
    messageLog(page, "#shots")
      .getByRole("list", { name: "Images" })
      .getByRole("button", { name: `View ${name}` }),
  ).toBeVisible()
})

test("files dropped on the conversation are attached; types chat refuses are named", async ({
  page,
}) => {
  const { slug, channel } = await adaChannel(page, "drops")
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const log = messageLog(page, "#drops")
  await expect(log).toBeVisible()
  const overlay = page.getByText("Drop files to attach", { exact: true })

  const transfer = await filesTransfer(page, [
    pngFile("wireframe.png"),
    { name: "diagram.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") },
    csvFile("schedule.csv"),
  ])
  await log.dispatchEvent("dragenter", { dataTransfer: transfer })
  await log.dispatchEvent("dragover", { dataTransfer: transfer })
  await expect(overlay).toBeVisible()

  await log.dispatchEvent("drop", { dataTransfer: transfer })
  await expect(overlay).toBeHidden()
  await expect(chips(page).getByRole("listitem")).toHaveCount(2)
  await expect(chips(page).getByRole("button", { name: "Remove wireframe.png" })).toBeVisible()
  await expect(chips(page).getByRole("button", { name: "Remove schedule.csv" })).toBeVisible()
  await expect(page.getByRole("alert")).toContainText("diagram.svg")
  await expect(chips(page)).not.toContainText("diagram.svg")

  await expect(sendButton(page)).toBeEnabled()
  await composer(page, "#drops").press("Enter")
  const sent = message(log, "Ada Lovelace", "schedule.csv")
  await expect(sent.getByRole("button", { name: "View wireframe.png" })).toBeVisible()
  await expect(sent).not.toContainText("diagram.svg")
})

test("a file removed before sending is deleted from the server", async ({ page }) => {
  const { slug, channel } = await adaChannel(page, "drafts")
  await page.goto(`/w/${slug}/chat/${channel.id}`)

  const uploads = `/api/chat/channels/${channel.id}/attachments`
  const uploaded = page.waitForResponse(
    (r) => new URL(r.url()).pathname === uploads && r.request().method() === "POST",
  )
  await filePicker(page).setInputFiles([csvFile("draft.csv")])
  const { attachment } = (await (await uploaded).json()) as {
    attachment: { id: string; url: string }
  }
  await expect(sendButton(page)).toBeEnabled()
  expect((await page.request.get(attachment.url)).status()).toBe(200)

  const deleted = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/api/chat/attachments/${attachment.id}` &&
      r.request().method() === "DELETE",
  )
  await chips(page).getByRole("button", { name: "Remove draft.csv" }).click()
  await expect(chips(page)).toBeHidden()
  await expect(sendButton(page)).toBeDisabled()
  expect((await deleted).status()).toBe(204)
  expect((await page.request.get(attachment.url)).status()).toBe(404)
})

test("a picture opens in a lightbox with a download link, and Escape closes it", async ({
  page,
}) => {
  const { slug, channel } = await adaChannel(page, "gallery")
  await postFilesViaApi(page, channel.id, "The new logo", [pngFile("logo.png")])
  await page.goto(`/w/${slug}/chat/${channel.id}`)

  const sent = message(messageLog(page, "#gallery"), "Ada Lovelace", "The new logo")
  await sent.getByRole("button", { name: "View logo.png" }).click()
  const lightbox = page.getByRole("dialog", { name: /logo\.png/ })
  await expect(lightbox).toBeVisible()
  const picture = lightbox.getByRole("img", { name: "logo.png" })
  await expect(picture).toBeVisible()
  await expect.poll(() => loaded(picture)).toBe(true)
  await expect(lightbox.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    /^\/api\/chat\/attachments\/[^/?]+\?download=1$/,
  )

  await page.keyboard.press("Escape")
  await expect(lightbox).toBeHidden()
})

test("the author removes a file from a sent message; a message left empty goes too", async ({
  page,
}) => {
  const { slug, channel } = await adaChannel(page, "cleanup")
  await postFilesViaApi(page, channel.id, "Figures attached", [
    pngFile("chart.png"),
    csvFile("figures.csv"),
  ])
  await postFilesViaApi(page, channel.id, "", [csvFile("stray.csv")])
  await page.goto(`/w/${slug}/chat/${channel.id}`)
  const log = messageLog(page, "#cleanup")

  const withText = message(log, "Ada Lovelace", "Figures attached")
  const card = withText.getByRole("list", { name: "Files" }).getByRole("listitem")
  await card.hover()
  await card.getByRole("button", { name: "Remove figures.csv from the message" }).click()
  const confirm = page.getByRole("dialog", { name: "Remove file" })
  await expect(confirm).toContainText("figures.csv is removed from the message for everyone.")
  await confirm.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(withText.getByRole("list", { name: "Files" })).toHaveCount(0)
  await expect(withText.getByRole("button", { name: "View chart.png" })).toBeVisible()
  await expect(withText).toContainText("Figures attached")

  const stray = message(log, "Ada Lovelace", "stray.csv")
  await stray.getByRole("list", { name: "Files" }).getByRole("listitem").hover()
  await stray.getByRole("button", { name: "Remove stray.csv from the message" }).click()
  await expect(confirm).toContainText("The message has nothing else, so it is deleted too.")
  await confirm.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(stray).toHaveCount(0)
  await expect(log.getByRole("article")).toHaveCount(1)

  const stored = await messagesViaApi(page, channel.id)
  expect(stored.map((m) => m.body)).toEqual(["Figures attached"])
})

test("a direct message of a file alone shows its name in the toast and the sidebar", async ({
  page,
  browser,
}) => {
  const { slug, workspaceId, adaId, grace } = await chatPair(page, browser)
  await page.goto(`/w/${slug}/chat`)
  await expectChatConnected(page, "Ada Lovelace")

  const direct = await openDirectViaApi(grace, workspaceId, adaId)
  await postFilesViaApi(grace, direct.id, "", [csvFile("timesheet.csv")])

  const toast = page
    .getByRole("region", { name: "Notifications" })
    .getByRole("status")
    .filter({ hasText: "Grace Hopper" })
  await expect(toast).toContainText("timesheet.csv")
  const row = chatSidebar(page).getByRole("button", { name: /^Grace Hopper/ })
  await expect(row).toHaveAccessibleName("Grace Hopper, 1 unread")
  await expect(row).toContainText("timesheet.csv")

  await row.click()
  await expect(
    message(messageLog(page, "Grace Hopper"), "Grace Hopper", "timesheet.csv").getByRole("link", {
      name: "timesheet.csv",
      exact: true,
    }),
  ).toBeVisible()
})

test("search finds a message by the name of its file", async ({ page }) => {
  const { slug, workspaceId, channel } = await adaChannel(page, "finance")
  const other = await createChannelViaApi(page, workspaceId, { name: "random" })
  await postFilesViaApi(page, channel.id, "", [csvFile("quarterly-report.csv")])
  await postFilesViaApi(page, other.id, "Lunch menu", [csvFile("menu.csv")])

  await page.goto(`/w/${slug}/chat`)
  await chatSidebar(page).getByRole("searchbox", { name: "Search chat" }).fill("quarterly")
  const results = page.getByRole("region", { name: "Search results" })
  await expect(results.getByRole("listitem")).toHaveCount(1)
  const hit = results.getByRole("listitem").first()
  await expect(hit).toContainText("quarterly-report.csv")
  await expect(hit).toContainText("finance")
  await expect(hit.locator("mark")).toHaveText(["quarterly"])

  await hit.getByRole("button").click()
  await expect(results).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/chat/${channel.id}$`))
  await expect(
    message(messageLog(page, "#finance"), "Ada Lovelace", "quarterly-report.csv").getByRole(
      "link",
      { name: "quarterly-report.csv", exact: true },
    ),
  ).toBeInViewport()
})
