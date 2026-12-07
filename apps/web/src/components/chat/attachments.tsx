import { isImageAttachment } from "@intesa/api/schemas"
import {
  Download,
  FileArchive,
  FileBraces,
  File as FileIcon,
  FileImage,
  FileSpreadsheet,
  FileText,
  Presentation,
  X,
} from "lucide-react"
import { useState } from "react"
import { Lightbox } from "@/components/ui/lightbox"
import type { ChatAttachment } from "@/lib/chat/api"
import { downloadUrl, fileSize } from "@/lib/chat/attachments"
import { cn } from "@/lib/utils"

/** An icon for a file by its type. */
export function FileTypeIcon({ mimeType, className }: { mimeType: string; className?: string }) {
  const Icon = mimeType.startsWith("image/")
    ? FileImage
    : /csv|tab-separated|spreadsheet/.test(mimeType)
      ? FileSpreadsheet
      : /presentation/.test(mimeType)
        ? Presentation
        : mimeType === "application/zip"
          ? FileArchive
          : /json|yaml/.test(mimeType)
            ? FileBraces
            : /pdf|text|document/.test(mimeType)
              ? FileText
              : FileIcon
  return <Icon aria-hidden className={className} />
}

/**
 * A message's files, under its text and before link previews: pictures as thumbnails that open
 * in a lightbox, other files as cards with a download link. `onRemove` (the author, or a
 * workspace owner) adds a remove button to each.
 */
export function MessageAttachments({
  attachments,
  onRemove,
}: {
  attachments: readonly ChatAttachment[]
  onRemove?: (attachment: ChatAttachment) => void
}) {
  const [open, setOpen] = useState<number | null>(null)
  if (attachments.length === 0) return null
  const images = attachments.filter(isImageAttachment)
  const files = attachments.filter((a) => !isImageAttachment(a))
  const single = images.length === 1

  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {images.length > 0 && (
        <ul className="flex max-w-[29rem] flex-wrap gap-1.5" aria-label="Images">
          {images.map((image, i) => (
            <li key={image.id} className="group/file relative max-w-full">
              <button
                type="button"
                onClick={() => setOpen(i)}
                aria-label={`View ${image.name}`}
                title={image.name}
                className={cn(
                  // A fixed box, so nothing below moves when the picture arrives.
                  "block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border/70 bg-muted/40 outline-none transition-colors hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring",
                  single ? "h-60 w-80" : "size-28",
                )}
              >
                <img
                  src={image.url}
                  alt={image.name}
                  loading="lazy"
                  decoding="async"
                  className={cn("size-full", single ? "object-contain" : "object-cover")}
                />
              </button>
              {onRemove && <RemoveFile attachment={image} onRemove={onRemove} overlay />}
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Files">
          {files.map((file) => (
            <li key={file.id}>
              <FileCard file={file} onRemove={onRemove} />
            </li>
          ))}
        </ul>
      )}
      {images.length > 0 && (
        <Lightbox
          images={images.map((a) => ({ src: a.url, alt: a.name }))}
          index={open !== null && open < images.length ? open : null}
          onIndexChange={setOpen}
          caption={(i) => {
            const image = images[i]
            if (!image) return null
            return (
              <>
                <span className="mr-2">{image.name}</span>
                <span className="mr-3 text-white/60">{fileSize(image.size)}</span>
                <a
                  href={downloadUrl(image)}
                  download={image.name}
                  className="text-white/70 underline-offset-2 hover:text-white hover:underline"
                >
                  Download
                </a>
              </>
            )
          }}
        />
      )}
    </div>
  )
}

function FileCard({
  file,
  onRemove,
}: {
  file: ChatAttachment
  onRemove?: (attachment: ChatAttachment) => void
}) {
  // PDFs open in a tab; everything else downloads.
  const pdf = file.mimeType === "application/pdf"
  return (
    <div className="group/file flex h-12 w-80 max-w-full items-center gap-2.5 rounded-lg border border-border/70 bg-muted/30 py-1.5 pr-1.5 pl-2">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background text-muted-foreground">
        <FileTypeIcon mimeType={file.mimeType} className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <a
          href={pdf ? file.url : downloadUrl(file)}
          {...(pdf ? { target: "_blank", rel: "noopener" } : { download: file.name })}
          title={file.name}
          className="block truncate text-[13px] font-medium outline-none hover:underline hover:underline-offset-2 focus-visible:underline"
        >
          {file.name}
        </a>
        <span className="block text-[11px] text-subtle-foreground">{fileSize(file.size)}</span>
      </span>
      {onRemove && <RemoveFile attachment={file} onRemove={onRemove} />}
      <a
        href={downloadUrl(file)}
        download={file.name}
        aria-label={`Download ${file.name}`}
        title="Download"
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
      >
        <Download aria-hidden />
      </a>
    </div>
  )
}

function RemoveFile({
  attachment,
  onRemove,
  overlay,
}: {
  attachment: ChatAttachment
  onRemove: (attachment: ChatAttachment) => void
  /** Over the corner of a thumbnail rather than in a row. */
  overlay?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={`Remove ${attachment.name} from the message`}
      title="Remove file"
      onClick={() => onRemove(attachment)}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-[opacity,color,background-color] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5",
        // Touch screens have no hover: shown once the message is tapped (it takes focus).
        "opacity-0 group-hover/file:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:group-focus-within:pointer-events-auto pointer-coarse:group-focus-within:opacity-100",
        overlay
          ? "absolute top-1 right-1 size-6 border border-border bg-popover/95 shadow-xs/5"
          : "size-7 hover:bg-accent",
      )}
    >
      <X aria-hidden />
    </button>
  )
}
