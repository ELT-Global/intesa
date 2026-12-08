import { isMediaAttachment, isVideoAttachment } from "@intesa/api/schemas"
import {
  Download,
  Expand,
  FileArchive,
  FileBraces,
  File as FileIcon,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
  X,
} from "lucide-react"
import { useRef, useState } from "react"
import { Lightbox, VideoThumbnail } from "@/components/ui/lightbox"
import type { ChatAttachment } from "@/lib/chat/api"
import { downloadUrl, fileSize } from "@/lib/chat/attachments"
import { cn } from "@/lib/utils"

/** An icon for a file by its type. */
export function FileTypeIcon({ mimeType, className }: { mimeType: string; className?: string }) {
  const Icon = mimeType.startsWith("image/")
    ? FileImage
    : mimeType.startsWith("video/")
      ? FileVideo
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
 * A message's files, under its text and before link previews: pictures and videos as
 * thumbnails that open in the spotlight (a lone video plays where it is, and opens from its
 * corner), other files as cards with a download link. `onRemove` (the author, or a workspace
 * owner) adds a remove button to each.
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
  const images = attachments.filter(isMediaAttachment)
  const files = attachments.filter((a) => !isMediaAttachment(a))
  const single = images.length === 1

  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {images.length > 0 && (
        <ul className="flex max-w-[29rem] flex-wrap gap-1.5" aria-label="Images and videos">
          {images.map((image, i) => (
            <li key={image.id} className="group/file relative max-w-full">
              {single && isVideoAttachment(image) ? (
                <InlineVideo video={image} onExpand={() => setOpen(i)} />
              ) : (
                <button
                  type="button"
                  onClick={() => setOpen(i)}
                  aria-label={`${isVideoAttachment(image) ? "Play" : "View"} ${image.name}`}
                  title={image.name}
                  className={cn(
                    // A fixed box, so nothing below moves when the picture arrives.
                    "group/thumb block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border/70 bg-muted/40 outline-none transition-colors hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring",
                    single ? "h-60 w-80" : "size-28",
                  )}
                >
                  {isVideoAttachment(image) ? (
                    <VideoThumbnail src={image.url} />
                  ) : (
                    <img
                      src={image.url}
                      alt={image.name}
                      loading="lazy"
                      decoding="async"
                      className={cn("size-full", single ? "object-contain" : "object-cover")}
                    />
                  )}
                </button>
              )}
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
          images={images.map((a) => ({
            src: a.url,
            alt: a.name,
            kind: isVideoAttachment(a) ? "video" : "image",
          }))}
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

/** A message's one video, played where it is; the corner button opens it in the spotlight. */
function InlineVideo({ video, onExpand }: { video: ChatAttachment; onExpand: () => void }) {
  const player = useRef<HTMLVideoElement>(null)
  return (
    <div className="relative h-60 w-80 max-w-full overflow-hidden rounded-lg border border-border/70 bg-black">
      {/* biome-ignore lint/a11y/useMediaCaption: recordings uploaded by people carry no captions */}
      <video
        ref={player}
        src={video.url}
        aria-label={video.name}
        title={video.name}
        controls
        preload="metadata"
        playsInline
        className="size-full object-contain"
      />
      <button
        type="button"
        aria-label={`Open ${video.name} larger`}
        title="Open larger"
        onClick={() => {
          // One player at a time: the spotlight's starts from the beginning.
          player.current?.pause()
          onExpand()
        }}
        className="absolute top-1 left-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-md bg-black/55 text-white opacity-0 outline-none transition-opacity group-hover/file:opacity-100 hover:bg-black/75 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:opacity-100 [&_svg]:size-3.5"
      >
        <Expand aria-hidden />
      </button>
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
