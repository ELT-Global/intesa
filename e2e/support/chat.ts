import { type Browser, expect, type Locator, type Page } from "@playwright/test"
import { createWorkspace, sameOrigin, signIn, uniqueEmail, uniqueName } from "./auth"
import { addMember, currentUserId, pageAs } from "./members"
import { workspaceIdBySlug } from "./projects"

export type SeededChannel = { id: string; name: string }
export type SeededMessage = { id: string; seq: number; body: string; clientId: string | null }

/** A unique, already-normalised channel name. */
export function channelName(prefix = "room"): string {
  return uniqueName(prefix).toLowerCase().replace(/\s+/g, "-")
}

/** Creates a channel through the API as the page's user (setup only). */
export async function createChannelViaApi(
  page: Page,
  workspaceId: string,
  input: { name: string; visibility?: "public" | "private"; memberIds?: string[] },
): Promise<SeededChannel> {
  const res = await page.request.post(`/api/workspaces/${workspaceId}/chat/channels`, {
    data: { visibility: "public", ...input },
  })
  expect(res.status()).toBe(201)
  const { channel } = (await res.json()) as { channel: { id: string; name: string } }
  return { id: channel.id, name: channel.name }
}

/**
 * Posts a message through the API as the page's user (setup only). `attachmentIds` are files
 * uploaded with uploadViaApi; with them the body may be empty.
 */
export async function postMessageViaApi(
  page: Page,
  channelId: string,
  body: string,
  attachmentIds?: string[],
): Promise<SeededMessage> {
  const res = await page.request.post(`/api/chat/channels/${channelId}/messages`, {
    data: { body, attachmentIds },
  })
  expect(res.status()).toBe(201)
  return ((await res.json()) as { message: SeededMessage }).message
}

export type ChatFile = { name: string; mimeType: string; buffer: Buffer }
export type SeededAttachment = { id: string; name: string; url: string }

// A 1×1 PNG: the server checks an image's bytes, so it has to be a real one.
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

export const pngFile = (name: string): ChatFile => ({
  name,
  mimeType: "image/png",
  buffer: PNG_BYTES,
})

export const csvFile = (name: string, rows = "quarter,total\nQ1,120\nQ2,140\n"): ChatFile => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from(rows),
})

/** Uploads a file for a message about to be sent, as the page's user (setup only). */
export async function uploadViaApi(
  page: Page,
  channelId: string,
  file: ChatFile,
): Promise<SeededAttachment> {
  const res = await page.request.post(`/api/chat/channels/${channelId}/attachments`, {
    ...sameOrigin,
    multipart: { file },
  })
  expect(res.status()).toBe(201)
  return ((await res.json()) as { attachment: SeededAttachment }).attachment
}

/** Posts a message carrying `files` (and `body`, which may be empty) through the API. */
export async function postFilesViaApi(
  page: Page,
  channelId: string,
  body: string,
  files: ChatFile[],
): Promise<SeededMessage> {
  const ids: string[] = []
  for (const file of files) ids.push((await uploadViaApi(page, channelId, file)).id)
  return postMessageViaApi(page, channelId, body, ids)
}

/** Opens (or finds) the page's user's direct conversation with `userId` (setup only). */
export async function openDirectViaApi(
  page: Page,
  workspaceId: string,
  userId: string,
): Promise<{ id: string }> {
  const res = await page.request.post(`/api/workspaces/${workspaceId}/chat/direct`, {
    data: { userId },
  })
  expect(res.ok()).toBe(true)
  return { id: ((await res.json()) as { channel: { id: string } }).channel.id }
}

/** Pins or unpins a message through the API as the page's user. */
export async function pinViaApi(page: Page, messageId: string, pinned: boolean) {
  const url = `/api/chat/messages/${messageId}/pin`
  const res = await (pinned
    ? page.request.put(url, sameOrigin)
    : page.request.delete(url, sameOrigin))
  expect(res.ok()).toBe(true)
}

/** The newest page of a conversation's messages, as the API returns them. */
export async function messagesViaApi(page: Page, channelId: string): Promise<SeededMessage[]> {
  const res = await page.request.get(`/api/chat/channels/${channelId}/messages?limit=100`)
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { messages: SeededMessage[] }).messages
}

export async function joinViaApi(page: Page, channelId: string) {
  const res = await page.request.post(`/api/chat/channels/${channelId}/join`, sameOrigin)
  expect(res.ok()).toBe(true)
}

export const chatSidebar = (page: Page) =>
  page.getByRole("complementary", { name: "Conversations" })

/**
 * The link for a channel in the chat sidebar. Its name may be preceded by "Private" and followed
 * by an unread count, so this matches on the channel name anywhere in it.
 */
export const channelLink = (page: Page, name: string) =>
  chatSidebar(page).getByRole("link", { name })

export const messageLog = (page: Page, label: string) =>
  page.getByRole("log", { name: `Messages in ${label}` })

export const composer = (page: Page, label: string) =>
  page.getByRole("textbox", { name: `Message ${label}`, exact: true })

type CodeMirrorContent = {
  cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } }
}

/**
 * The Markdown in a message box (or the edit box): the textarea's value while the editor is
 * still loading, then CodeMirror's document, since the live preview hides markers away from
 * the caret and the placeholder sits in the same element.
 */
export const composerText = (box: Locator) =>
  box.evaluate((el) => {
    if (el instanceof HTMLTextAreaElement) return el.value
    return (el as CodeMirrorContent).cmTile?.root?.view?.state.doc.toString() ?? null
  })

export const expectComposerText = (box: Locator, text: string, options?: { timeout?: number }) =>
  expect.poll(() => composerText(box), options).toBe(text)

/**
 * Waits for the live Markdown editor to replace the textarea the box starts as. Needed before
 * Enter in a list or code block: the textarea simply sends.
 */
export const expectLiveComposer = (box: Locator) => expect(box).toHaveClass(/\bcm-content\b/)

/** The message by `author` whose text contains `text`. */
export const message = (scope: Page | Locator, author: string, text: string | RegExp) =>
  scope.getByRole("article", { name: new RegExp(`^${author}, `) }).filter({ hasText: text })

export const chatNavLink = (page: Page) =>
  page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: /^Chat/ })

/**
 * Waits until the page's chat socket is open: the person's own card in the chat sidebar shows
 * them online only while it is.
 */
export async function expectChatConnected(page: Page, name: string) {
  await expect(
    chatSidebar(page)
      .getByRole("button", { name: `${name} (you)`, exact: true })
      .getByText("Online", { exact: true }),
  ).toBeAttached()
}

/**
 * Ada Lovelace (on `page`) owns a new workspace that Grace Hopper (her own browser context, on the
 * returned `grace` page) belongs to as well.
 */
export async function chatPair(page: Page, browser: Browser) {
  const graceEmail = uniqueEmail("grace")
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada Lovelace" })
  const slug = await createWorkspace(page, uniqueName())
  const workspaceId = await workspaceIdBySlug(page, slug)
  const grace = await pageAs(browser, graceEmail, "Grace Hopper")
  const graceId = await currentUserId(grace)
  await addMember(page, workspaceId, graceEmail)
  return { slug, workspaceId, adaId: await currentUserId(page), graceId, grace, graceEmail }
}

/** A chat popup in the dock, e.g. "Chat with Grace Hopper" or "#launch chat". */
export const chatPopup = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true })

export const popupLog = (popup: Locator, label: string) =>
  popup.getByRole("log", { name: `Messages in ${label}` })

export const popupComposer = (popup: Locator, label: string) =>
  popup.getByRole("textbox", { name: `Message ${label}`, exact: true })

/** The chat toast whose title mentions `who`. */
export const chatToast = (page: Page, who: string | RegExp) =>
  page.getByRole("region", { name: "Notifications" }).getByRole("status").filter({ hasText: who })

/**
 * Opens chat until the socket is up, then moves to Home through the nav (same tab, so the
 * socket stays open): the page where chat popups show.
 */
export async function connectAndLeaveChat(page: Page, slug: string, name = "Ada Lovelace") {
  await page.goto(`/w/${slug}/chat`)
  await expectChatConnected(page, name)
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Home" })
    .click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/home$`))
}
