import { unzipSync } from "fflate"
import { bodyLimit } from "hono/body-limit"
import { sniffImage } from "../artifacts/files"
import { ApiError } from "../lib/errors"
import { CHAT_ATTACHMENT_MAX_BYTES, chatAttachmentType, isImageAttachment } from "./schemas"

// Files attached to chat messages: reading and checking an upload, and serving it back. The
// formats are chat's own (see CHAT_ATTACHMENT_TYPES); artifacts keep theirs.

export const chatUploadLimit = bodyLimit({
  // Leave room for the multipart headers; the file's own size is checked separately.
  maxSize: CHAT_ATTACHMENT_MAX_BYTES + 64 * 1024,
  onError: () => {
    throw new ApiError("VALIDATION_ERROR", "Files must be 10 MB or smaller.")
  },
})

// The parts a zip-based document must contain to be what its extension says.
const containers: Record<string, (names: Set<string>, mimetype: string | undefined) => boolean> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": (n) =>
    n.has("[Content_Types].xml") && n.has("word/document.xml"),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": (n) =>
    n.has("[Content_Types].xml") && n.has("xl/workbook.xml"),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": (n) =>
    n.has("[Content_Types].xml") && n.has("ppt/presentation.xml"),
  "application/vnd.oasis.opendocument.text": (_, m) =>
    m === "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet": (_, m) =>
    m === "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation": (_, m) =>
    m === "application/vnd.oasis.opendocument.presentation",
  "application/zip": () => true,
}

// Whether the bytes are what the extension's type promises, so a renamed binary is refused.
function matches(mimeType: string, content: Buffer) {
  if (isImageAttachment({ mimeType })) return sniffImage(content) === mimeType
  if (mimeType === "application/pdf") return content.subarray(0, 5).toString() === "%PDF-"
  const container = containers[mimeType]
  if (container) {
    try {
      // Reads the central directory only, without expanding anything but a tiny `mimetype`.
      const names = new Set<string>()
      const entries = unzipSync(content, {
        filter: (entry) => {
          names.add(entry.name)
          return entry.name === "mimetype" && entry.originalSize < 256
        },
      })
      const mimetype = entries.mimetype && new TextDecoder().decode(entries.mimetype)
      return container(names, mimetype)
    } catch {
      return false
    }
  }
  // The rest is text.
  try {
    return !new TextDecoder("utf-8", { fatal: true }).decode(content).includes("\0")
  } catch {
    return false
  }
}

// Reads the one `file` of a multipart upload and checks it is a file chat takes.
export async function readChatFile(req: Request) {
  let form: Awaited<ReturnType<Request["formData"]>>
  try {
    form = await req.formData()
  } catch {
    throw new ApiError("VALIDATION_ERROR", "Upload a file using multipart/form-data.")
  }
  const file = form.get("file")
  if (!(file instanceof File) || form.getAll("file").length !== 1)
    throw new ApiError("VALIDATION_ERROR", "Upload exactly one file at a time.")
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject unsafe filename characters
  if (!file.name || file.name.length > 255 || /[/\u0000-\u001f\u007f]/.test(file.name))
    throw new ApiError(
      "VALIDATION_ERROR",
      "Use a filename of at most 255 characters without paths or control characters.",
    )
  const mimeType = chatAttachmentType(file.name)
  if (!mimeType)
    throw new ApiError(
      "VALIDATION_ERROR",
      "Attach images (PNG, JPEG, GIF, WebP), PDFs, text, Office or OpenDocument files, or zips.",
    )
  if (file.size > CHAT_ATTACHMENT_MAX_BYTES)
    throw new ApiError("VALIDATION_ERROR", "Files must be 10 MB or smaller.")
  const content = Buffer.from(await file.arrayBuffer())
  if (!matches(mimeType, content))
    throw new ApiError("VALIDATION_ERROR", "The file content does not match its format.")
  return { name: file.name, mimeType, size: content.length, content }
}

export type ChatFile = Awaited<ReturnType<typeof readChatFile>>

const TEXT_TYPES = ["application/json", "application/yaml"]

// Serves an attachment. Images and PDFs open in the browser unless `download`; everything else
// is always a download, so no uploaded text is ever rendered as a page of this site.
export function attachmentResponse(
  file: { name: string; mimeType: string; size: number; content: Uint8Array },
  download: boolean,
) {
  const inline = !download && (isImageAttachment(file) || file.mimeType === "application/pdf")
  const text = file.mimeType.startsWith("text/") || TEXT_TYPES.includes(file.mimeType)
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": text ? `${file.mimeType}; charset=utf-8` : file.mimeType,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Content-Length": String(file.size),
      // An attachment's bytes never change under its id.
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      // In case a browser renders a download anyway. Not on images and PDFs: a raster image
      // runs nothing, and sandboxing a PDF would disable the browser's viewer.
      ...(isImageAttachment(file) || file.mimeType === "application/pdf"
        ? {}
        : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
    },
  })
}
