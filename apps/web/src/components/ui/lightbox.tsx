import * as D from "@radix-ui/react-dialog"
import { ChevronLeft, ChevronRight, X } from "lucide-react"
import type { KeyboardEvent, ReactNode } from "react"
import { cn } from "@/lib/utils"
import { dialogAnimation, overlayAnimation } from "./animation"
import { Button } from "./button"

export type LightboxImage = { src: string; alt: string }

/**
 * Images shown one at a time over the page, stepped through with the arrow keys or buttons,
 * wrapping at either end. `index` is the one shown, null when closed.
 */
export function Lightbox({
  images,
  index,
  onIndexChange,
  caption,
  onImageError,
}: {
  images: LightboxImage[]
  index: number | null
  onIndexChange: (index: number | null) => void
  /** Shown above the image, for the image at that index. */
  caption?: (index: number) => ReactNode
  onImageError?: () => void
}) {
  const current = index === null ? undefined : images[index]
  const many = images.length > 1
  const step = (by: number) =>
    index !== null && onIndexChange((index + by + images.length) % images.length)

  function onKeyDown(e: KeyboardEvent) {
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
          {/* Clicking around the image closes, as on the overlay. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape and the close button do this by keyboard */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-6"
            onClick={(e) => e.target === e.currentTarget && onIndexChange(null)}
          >
            {current && (
              <img
                key={current.src}
                src={current.src}
                alt={current.alt}
                referrerPolicy="no-referrer"
                onError={onImageError}
                className="max-h-full max-w-full rounded-md object-contain shadow-2xl"
              />
            )}
            {many && (
              <>
                <NavButton side="left" label="Previous image" onClick={() => step(-1)} />
                <NavButton side="right" label="Next image" onClick={() => step(1)} />
              </>
            )}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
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
