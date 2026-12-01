import * as P from "@radix-ui/react-popover"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { menuAnimation } from "@/components/ui/animation"
import { cn } from "@/lib/utils"

// Long enough to cross the gap between the icon and the popover.
const CLOSE_DELAY_MS = 150

/**
 * An icon on a task card that shows a popover while hovered or focused. It is not a button (the
 * card already is one), so it opens on hover and focus rather than on click. The pointer can
 * move into the popover, so it may hold links.
 */
export function CardHint({
  label,
  className,
  icon,
  children,
}: {
  label: string
  className?: string
  icon: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const contentRef = useRef<HTMLDivElement>(null)

  const show = () => {
    clearTimeout(closeTimer.current)
    setOpen(true)
  }
  const hide = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS)
  }
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Anchor asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: the card is a button, which cannot contain one. */}
        <span
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focus is how keyboard users reach the popover.
          tabIndex={0}
          aria-label={label}
          onPointerEnter={show}
          onPointerLeave={hide}
          onFocus={show}
          onBlur={(e) => {
            if (!contentRef.current?.contains(e.relatedTarget as Node | null)) hide()
          }}
          onKeyDown={(e) => {
            // Into the popover, so its links can be reached from the keyboard.
            if (e.key !== "ArrowDown") return
            const first = contentRef.current?.querySelector<HTMLElement>("button, a")
            if (!first) return
            e.preventDefault()
            e.stopPropagation()
            first.focus()
          }}
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            className,
          )}
        >
          {icon}
        </span>
      </P.Anchor>
      <P.Portal>
        <P.Content
          ref={contentRef}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerEnter={show}
          onPointerLeave={hide}
          onBlur={(e) => {
            if (!contentRef.current?.contains(e.relatedTarget as Node | null)) hide()
          }}
          // React events bubble through the portal to the card; keep them here.
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className={cn(
            "origin-(--radix-popover-content-transform-origin) z-50 outline-none flex w-64 max-w-[calc(100vw-1rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg/5",
            menuAnimation,
          )}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}
