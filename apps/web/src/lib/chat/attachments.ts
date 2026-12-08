import {
  CHAT_ATTACHMENTS_MAX,
  type ChatAttachment,
  chatAttachmentMaxBytes,
  chatAttachmentType,
} from "@intesa/api/schemas"
import { ApiError } from "../api"
import { previewText } from "./mentions"

// Files on chat messages: checking them before upload, uploading them, and describing them in
// one-line previews. Files travel beside the text (as attachment ids), never inside it.

const UNITS = ["B", "KB", "MB", "GB"]

/** 1536 -> "1.5 KB". */
export function fileSize(bytes: number): string {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}

/** Why a file cannot be attached, or null when it can (the server checks again). */
export function fileProblem(file: { name: string; size: number }): string | null {
  const mimeType = chatAttachmentType(file.name)
  if (!mimeType) return `${file.name}: this type of file can't be attached.`
  const max = chatAttachmentMaxBytes(mimeType)
  if (file.size > max) {
    return `${file.name} is larger than ${max / (1024 * 1024)} MB.`
  }
  if (file.size === 0) return `${file.name} is empty.`
  return null
}

/**
 * Splits files picked, dropped or pasted into those to upload and messages about the rest,
 * given how many the message already has. A message holds at most CHAT_ATTACHMENTS_MAX.
 */
export function checkFiles<F extends { name: string; size: number }>(
  files: readonly F[],
  already: number,
): { accepted: F[]; errors: string[] } {
  const accepted: F[] = []
  const errors: string[] = []
  const over: F[] = []
  for (const file of files) {
    const problem = fileProblem(file)
    if (problem) errors.push(problem)
    else if (already + accepted.length >= CHAT_ATTACHMENTS_MAX) over.push(file)
    else accepted.push(file)
  }
  const [first] = over
  if (first) {
    const rest = over.length > 1 ? ` and ${over.length - 1} more` : ""
    errors.push(
      `A message can carry up to ${CHAT_ATTACHMENTS_MAX} files; ${first.name}${rest} left out.`,
    )
  }
  return { accepted, errors }
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
}

const pad = (n: number) => String(n).padStart(2, "0")

/** "pasted-2026-12-07-1430.png" for an image pasted at 14:30; null for other types. */
export function pastedFileName(type: string, at: Date): string | null {
  const ext = IMAGE_EXTENSIONS[type]
  if (!ext) return null
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `pasted-${day}-${pad(at.getHours())}${pad(at.getMinutes())}.${ext}`
}

// What browsers call an image taken from the clipboard rather than from a file.
const GENERIC_NAME = /^(|blob|image|image\.(png|jpe?g|gif|webp))$/i

/**
 * Names a pasted file. Screenshots and copied images arrive as "image.png" or nameless; they
 * get a name from the time they were pasted. Files copied from a folder keep their own names.
 */
export function namePasted(file: File, at: Date): File {
  if (!GENERIC_NAME.test(file.name)) return file
  const name = pastedFileName(file.type, at)
  return name ? new File([file], name, { type: file.type, lastModified: file.lastModified }) : file
}

/**
 * The files to attach from a paste, or none when the clipboard holds text: copying from a
 * spreadsheet or a word processor also puts a picture of the selection on the clipboard, and
 * the person meant the text.
 */
export function pastedFiles(
  data: { getData(format: string): string; files: ArrayLike<File> },
  at: Date,
): File[] {
  if (data.getData("text/plain").trim()) return []
  return Array.from(data.files, (f) => namePasted(f, at))
}

/** "📎 report.pdf" or "📎 report.pdf and 2 more": a message's files, for previews. */
export function filesLabel(count: number, firstName: string | null): string {
  if (count <= 0) return ""
  const name = firstName ?? "a file"
  return `📎 ${name}${count > 1 ? ` and ${count - 1} more` : ""}`
}

/** A one-line preview of a message: its text, or its files when it has no text. */
export function messagePreview(
  body: string,
  files: { count: number; firstName: string | null },
  nameOf: (userId: string) => string | undefined,
): string {
  return previewText(body, nameOf) || filesLabel(files.count, files.firstName)
}

/** The same for a whole message. */
export function previewOfMessage(
  message: { body: string; attachments: readonly ChatAttachment[] },
  nameOf: (userId: string) => string | undefined,
): string {
  return messagePreview(
    message.body,
    {
      count: message.attachments.length,
      firstName: message.attachments[0]?.name ?? null,
    },
    nameOf,
  )
}

/** The files of a search result whose names contain the query. */
export function matchingFiles(attachments: readonly ChatAttachment[], query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return attachments.filter((a) => a.name.toLowerCase().includes(q))
}

/** The address that downloads a file whatever its type. */
export const downloadUrl = (a: ChatAttachment) => `${a.url}?download=1`

// Network failures and server errors are worth another try; anything else is the server
// saying no to this file.
export const uploadRetryable = (err: unknown) =>
  !(err instanceof ApiError) || err.status >= 500 || [401, 408, 429].includes(err.status)

export class UploadAborted extends Error {
  constructor() {
    super("Upload cancelled")
  }
}

/**
 * Uploads one file for a message about to be sent in `channelId`. XHR rather than fetch, for
 * upload progress. Resolves to the pending attachment; rejects with an ApiError when refused.
 */
export function uploadAttachment(
  channelId: string,
  file: File,
  opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", `/api/chat/channels/${encodeURIComponent(channelId)}/attachments`)
    xhr.responseType = "json"
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => {
      const data = xhr.response as {
        attachment?: ChatAttachment
        code?: string
        message?: string
      } | null
      if (xhr.status >= 200 && xhr.status < 300 && data?.attachment) resolve(data.attachment)
      else {
        reject(
          new ApiError(
            xhr.status,
            data?.code ?? "UNKNOWN",
            data?.message ?? `Upload failed (${xhr.status})`,
          ),
        )
      }
    }
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection."))
    xhr.ontimeout = xhr.onerror
    xhr.onabort = () => reject(new UploadAborted())
    if (opts.signal) {
      if (opts.signal.aborted) {
        reject(new UploadAborted())
        return
      }
      opts.signal.addEventListener("abort", () => xhr.abort(), { once: true })
    }
    const body = new FormData()
    body.set("file", file)
    xhr.send(body)
  })
}

/** Whether a pending upload still exists (uploads not sent are removed after a day). */
export async function attachmentExists(a: ChatAttachment): Promise<boolean> {
  try {
    const res = await fetch(a.url, { method: "HEAD", credentials: "same-origin" })
    return res.status !== 404
  } catch {
    // Unknown: let the send itself tell.
    return true
  }
}
