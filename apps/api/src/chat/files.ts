import { unzipSync } from "fflate"
import { bodyLimit } from "hono/body-limit"
import { isMediaOf } from "../artifacts/files"
import { ApiError } from "../lib/errors"
import { bytesResponse } from "../lib/range"
import {
  CHAT_VIDEO_MAX_BYTES,
  chatAttachmentMaxBytes,
  chatAttachmentType,
  isMediaAttachment,
} from "./schemas"

// Files attached to chat messages: reading and checking an upload, and serving it back. The
// formats are chat's own (see CHAT_ATTACHMENT_TYPES); artifacts keep theirs.

export const chatUploadLimit = bodyLimit({
  // Leave room for the multipart headers; the file's own size is checked separately.
  maxSize: CHAT_VIDEO_MAX_BYTES + 64 * 1024,
  onError: () => {
    throw new ApiError("VALIDATION_ERROR", "Files must be 25 MB or smaller.")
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
  if (isMediaAttachment({ mimeType })) return isMediaOf(mimeType, content)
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
      "Attach images (PNG, JPEG, GIF, WebP), videos (MP4, WebM), PDFs, text, Office or OpenDocument files, or zips.",
    )
  const max = chatAttachmentMaxBytes(mimeType)
  if (file.size > max)
    throw new ApiError(
      "VALIDATION_ERROR",
      `${mimeType.startsWith("video/") ? "Videos" : "Files"} must be ${max / (1024 * 1024)} MB or smaller.`,
    )
  const content = Buffer.from(await file.arrayBuffer())
  if (!matches(mimeType, content))
    throw new ApiError("VALIDATION_ERROR", "The file content does not match its format.")
  return { name: file.name, mimeType, size: content.length, content }
}

export type ChatFile = Awaited<ReturnType<typeof readChatFile>>

const TEXT_TYPES = ["application/json", "application/yaml"]

// Serves an attachment. Images, videos and PDFs open in the browser unless `download`;
// everything else is always a download, so no uploaded text is ever rendered as a page of this
// site. `range` is the request's Range header, so a video can be sought through.
export function attachmentResponse(
  file: { name: string; mimeType: string; size: number; content: Uint8Array },
  download: boolean,
  range?: string | null,
) {
  const viewable = isMediaAttachment(file) || file.mimeType === "application/pdf"
  const inline = !download && viewable
  const text = file.mimeType.startsWith("text/") || TEXT_TYPES.includes(file.mimeType)
  return bytesResponse(
    file.content,
    {
      "Content-Type": text ? `${file.mimeType}; charset=utf-8` : file.mimeType,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      // An attachment's bytes never change under its id.
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      // In case a browser renders a download anyway. Not on images, videos and PDFs: a raster
      // image or a video runs nothing, and sandboxing a PDF would disable the browser's viewer.
      ...(viewable ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
    },
    range,
  )
}
