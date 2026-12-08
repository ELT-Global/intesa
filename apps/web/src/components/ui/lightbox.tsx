import * as D from "@radix-ui/react-dialog"
import { ChevronLeft, ChevronRight, Play, X } from "lucide-react"
import type { KeyboardEvent, ReactNode } from "react"
import { cn } from "@/lib/utils"
import { dialogAnimation, overlayAnimation } from "./animation"
import { Button } from "./button"

export type LightboxItem = { src: string; alt: string; kind?: "image" | "video" }

/**
 * Pictures and videos shown one at a time over the page, stepped through with the arrow keys
 * or buttons, wrapping at either end. `index` is the one shown, null when closed. A video plays
 * from the start with its controls; the arrow keys seek in it while it has focus.
 */
export function Lightbox({
  images,
  index,
  onIndexChange,
  caption,
  onImageError,
}: {
  images: LightboxItem[]
  index: number | null
  onIndexChange: (index: number | null) => void
  /** Shown above the item, for the one at that index. */
  caption?: (index: number) => ReactNode
  onImageError?: () => void
}) {
  const current = index === null ? undefined : images[index]
  const many = images.length > 1
  const step = (by: number) =>
    index !== null && onIndexChange((index + by + images.length) % images.length)

  function onKeyDown(e: KeyboardEvent) {
    // A focused video takes the arrow keys to seek.
    if (e.target instanceof HTMLVideoElement) return
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault()
      step(e.key === "ArrowLeft" ? -1 : 1)
    }
  }

  return (
    <D.Root open={current !== undefined} onOpenChange={(open) => !open && onIndexChange(null)}>
      <D.Portal>
        <D.Overlay className={cn("fixed inset-0 z-50 bg-black/85", overlayAnimation)} />
        <D.Content
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          className={cn(
            "fixed inset-0 z-50 flex flex-col text-white outline-none",
            dialogAnimation,
          )}
        >
          <div className="flex items-center gap-3 px-4 py-3 text-sm">
            <D.Title className="min-w-0 flex-1 truncate">
              {index !== null && (caption?.(index) ?? current?.alt)}
            </D.Title>
            {many && index !== null && (
              <span className="shrink-0 tabular-nums text-white/70" aria-live="polite">
                {index + 1} / {images.length}
              </span>
            )}
            <D.Close asChild>
              <Button
                variant="ghost"
                size="sm"
                icon
                aria-label="Close"
                className="text-white hover:bg-white/10 hover:text-white"
              >
                <X />
              </Button>
            </D.Close>
          </div>
          {/* Clicking around the item closes, as on the overlay. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape and the close button do this by keyboard */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-6"
            onClick={(e) => e.target === e.currentTarget && onIndexChange(null)}
          >
            {current?.kind === "video" ? (
              // biome-ignore lint/a11y/useMediaCaption: recordings uploaded by people carry no captions
              <video
                key={current.src}
                src={current.src}
                aria-label={current.alt}
                controls
                autoPlay
                playsInline
                onError={onImageError}
                className="max-h-full max-w-full rounded-md bg-black shadow-2xl"
              />
            ) : (
              current && (
                <img
                  key={current.src}
                  src={current.src}
                  alt={current.alt}
                  referrerPolicy="no-referrer"
                  onError={onImageError}
                  className="max-h-full max-w-full rounded-md object-contain shadow-2xl"
                />
              )
            )}
            {many && (
              <>
                <NavButton side="left" label="Previous" onClick={() => step(-1)} />
                <NavButton side="right" label="Next" onClick={() => step(1)} />
              </>
            )}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/**
 * A video's first frame with a play mark, for a thumbnail that opens it elsewhere. Fills its
 * box; `fit` as for an image.
 */
export function VideoThumbnail({
  src,
  fit = "cover",
  onError,
}: {
  src: string
  fit?: "cover" | "contain"
  onError?: () => void
}) {
  return (
    <span className="relative block size-full bg-black">
      <video
        // The fragment asks for a frame a moment in, which browsers then show as the still.
        src={src.startsWith("blob:") ? src : `${src}#t=0.1`}
        preload="metadata"
        muted
        playsInline
        tabIndex={-1}
        aria-hidden
        onError={onError}
        className={cn(
          "pointer-events-none size-full",
          fit === "cover" ? "object-cover" : "object-contain",
        )}
      />
      <PlayMark />
    </span>
  )
}

/** A round play button drawn over a video's still. */
export function PlayMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute top-1/2 left-1/2 flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white transition-colors group-hover/thumb:bg-black/75",
        className,
      )}
    >
      <Play className="ml-0.5 size-4 fill-current" />
    </span>
  )
}

function NavButton({
  side,
  label,
  onClick,
}: {
  side: "left" | "right"
  label: string
  onClick: () => void
}) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight
  return (
    <Button
      variant="ghost"
      icon
      aria-label={label}
      onClick={onClick}
      className={cn(
        "absolute top-1/2 size-10 -translate-y-1/2 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white",
        side === "left" ? "left-3" : "right-3",
      )}
    >
      <Icon className="size-5" />
    </Button>
  )
}
