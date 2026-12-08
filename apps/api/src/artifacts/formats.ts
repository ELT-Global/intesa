export const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024
// Full-screen PNG captures on high-density displays often pass 5 MB.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
// Short screen recordings; the bytes live in the database, so this stays modest.
export const MAX_VIDEO_BYTES = 25 * 1024 * 1024

const formats: Record<string, { mime: string; aliases?: string[] }> = {
  html: { mime: "text/html" },
  htm: { mime: "text/html" },
  pdf: { mime: "application/pdf" },
  md: { mime: "text/markdown", aliases: ["text/plain", "text/x-markdown"] },
  markdown: { mime: "text/markdown", aliases: ["text/plain", "text/x-markdown"] },
  doc: { mime: "application/msword" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  odt: { mime: "application/vnd.oasis.opendocument.text" },
  ods: { mime: "application/vnd.oasis.opendocument.spreadsheet" },
  odp: { mime: "application/vnd.oasis.opendocument.presentation" },
  odg: { mime: "application/vnd.oasis.opendocument.graphics" },
  // Raster screenshots only: SVG can carry script.
  png: { mime: "image/png" },
  jpg: { mime: "image/jpeg" },
  jpeg: { mime: "image/jpeg" },
  gif: { mime: "image/gif" },
  webp: { mime: "image/webp" },
  // Screen recordings, shown in the description like screenshots.
  mp4: { mime: "video/mp4" },
  webm: { mime: "video/webm" },
}

export const isImage = (mimeType: string) => mimeType.startsWith("image/")
export const isVideo = (mimeType: string) => mimeType.startsWith("video/")
/** Pictures and recordings: shown where they are pasted rather than listed as documents. */
export const isMedia = (mimeType: string) => isImage(mimeType) || isVideo(mimeType)

/** The non-media formats, for pickers that attach documents rather than screenshots. */
export const DOCUMENT_ACCEPT = Object.entries(formats)
  .filter(([, format]) => !isMedia(format.mime))
  .map(([ext]) => `.${ext}`)
  .join(",")

export const maxBytes = (mimeType: string) =>
  isVideo(mimeType) ? MAX_VIDEO_BYTES : isImage(mimeType) ? MAX_IMAGE_BYTES : MAX_ARTIFACT_BYTES

/** Browsers may omit MIME or report a generic binary type; the extension remains required. */
export function artifactFileError(file: { name: string; type: string; size: number }) {
  const format = artifactFormat(file.name)
  if (!format)
    return "Only HTML, PDF, Markdown, Word, OpenDocument, images and MP4 or WebM videos are allowed."
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject unsafe filename characters
  if (file.name.length > 255 || /[/\u0000-\u001f\u007f]/.test(file.name))
    return "Use a filename of at most 255 characters without paths or control characters."
  if (file.size > maxBytes(format.mime))
    return isVideo(format.mime)
      ? "Videos must be 25 MB or smaller."
      : isImage(format.mime)
        ? "Images must be 10 MB or smaller."
        : "Artifacts must be 5 MB or smaller."
  const mime = file.type.toLowerCase().split(";")[0]?.trim() ?? ""
  if (
    mime &&
    mime !== "application/octet-stream" &&
    mime !== format.mime &&
    !format.aliases?.includes(mime)
  )
    return "The file type does not match its extension."
  return null
}

export function artifactFormat(name: string) {
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
  return Object.hasOwn(formats, extension) ? formats[extension] : undefined
}
