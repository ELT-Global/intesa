import { X } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { cn } from "@/lib/utils"
import { Button } from "./button"

// Small stacked notifications at the bottom right, e.g. a new direct message, kept clear of a
// conversation's composer, the chat popups and the error notice. Each one closes itself after a
// while; the countdown waits while the pointer or focus is on it, and while the tab is hidden, so
// nothing expires unseen.

export type Toast = {
  id: string
  title: string
  description?: string
  /** Leading visual, such as the sender's avatar. */
  icon?: ReactNode
  /** Runs when the toast is clicked; the toast then closes. */
  onSelect?: () => void
}

const MAX = 4
const DURATION_MS = 6000

let toasts: Toast[] = []
const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}

/** Shows a toast; one with the same id replaces the earlier one. */
export function toast(t: Toast) {
  toasts = [...toasts.filter((x) => x.id !== t.id), t].slice(-MAX)
  emit()
}

export function dismissToast(id: string) {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** Mount once. */
export function Toaster() {
  const list = useSyncExternalStore(
    subscribe,
    () => toasts,
    () => toasts,
  )
  if (list.length === 0) return null
  return (
    <section
      aria-label="Notifications"
      // Above an open chat popup when there is one (see ChatDock).
      className="pointer-events-none fixed right-4 bottom-[max(5rem,calc(var(--chat-dock-height,0rem)+0.75rem))] z-[55] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 transition-[bottom] duration-300 ease-drawer"
    >
      {list.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </section>
  )
}

function ToastItem({ toast: t }: { toast: Toast }) {
  const [held, setHeld] = useState(false)
  const remaining = useRef(DURATION_MS)
  const [visible, setVisible] = useState(() => document.visibilityState === "visible")

  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible")
    document.addEventListener("visibilitychange", onChange)
    return () => document.removeEventListener("visibilitychange", onChange)
  }, [])

  useEffect(() => {
    if (held || !visible) return
    const started = Date.now()
    const timer = setTimeout(() => dismissToast(t.id), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(1000, remaining.current - (Date.now() - started))
    }
  }, [held, visible, t.id])

  const body = (
    <>
      {t.icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{t.title}</span>
        {t.description && (
          <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
            {t.description}
          </span>
        )}
      </span>
    </>
  )

  return (
    <div
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className={cn(
        "pointer-events-auto flex items-start gap-1 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg",
        "animate-in fade-in-0 duration-200 motion-safe:slide-in-from-bottom-2 motion-reduce:duration-150",
      )}
    >
      {t.onSelect ? (
        <button
          type="button"
          onClick={() => {
            dismissToast(t.id)
            t.onSelect?.()
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-md p-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-2.5 p-1.5">{body}</div>
      )}
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label="Dismiss notification"
        onClick={() => dismissToast(t.id)}
      >
        <X />
      </Button>
    </div>
  )
}
