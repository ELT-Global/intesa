import { useQuery } from "@tanstack/react-query"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { ChevronUp, Hash, Lock, Maximize2, Minus, X } from "lucide-react"
import { type KeyboardEvent, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { errorMessage } from "@/components/page"
import { Skeleton } from "@/components/skeleton"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { FormError } from "@/components/ui/field"
import { ApiError } from "@/lib/api"
import { type DockPopup, dock, dockCapacity, isChatPath, useDock } from "@/lib/chat/dock"
import { useChat } from "@/lib/chat/provider"
import { channelQuery, conversationsQuery } from "@/lib/chat/queries"
import { cn } from "@/lib/utils"
import { UnreadPill } from "./chat-sidebar"
import type { ComposerHandle } from "./composer"
import { ConversationBody, MessagesSkeleton } from "./conversation"
import { OnlineDot } from "./members-dialog"

// Popup height while expanded; toasts and notices read it to stay clear of the dock.
const EXPANDED_HEIGHT = "min(28rem, calc(100dvh - 4rem))"
const PHONE_HEIGHT = "70dvh"
const HEADER_HEIGHT = "2.5rem"

const subscribeResize = (listener: () => void) => {
  window.addEventListener("resize", listener)
  return () => window.removeEventListener("resize", listener)
}

/** How many popups fit side by side in this window. */
function useCapacity() {
  return useSyncExternalStore(
    subscribeResize,
    () => dockCapacity(window.innerWidth),
    () => 1,
  )
}

/**
 * Conversation popups along the bottom right, old-Facebook style, on every page but the chat
 * page (which shows the full conversation; the popups come back when you leave it).
 */
export function ChatDock() {
  const { workspace } = useChat()
  const popups = useDock(workspace.id)
  const capacity = useCapacity()
  const onChat = useRouterState({ select: (s) => isChatPath(s.location.pathname) })
  const shown = onChat ? [] : popups.slice(0, capacity)

  const height =
    shown.length === 0
      ? null
      : shown.some((p) => !p.collapsed)
        ? capacity > 1
          ? EXPANDED_HEIGHT
          : PHONE_HEIGHT
        : HEADER_HEIGHT
  useEffect(() => {
    if (!height) return
    const root = document.documentElement.style
    root.setProperty("--chat-dock-height", height)
    return () => {
      root.removeProperty("--chat-dock-height")
    }
  }, [height])

  if (shown.length === 0) return null
  return (
    <div className="pointer-events-none fixed bottom-0 z-30 flex flex-row-reverse items-end gap-2 max-md:inset-x-0 md:right-4">
      {shown.map((popup) => (
        <ChatPopup key={popup.channelId} popup={popup} />
      ))}
    </div>
  )
}

function ChatPopup({ popup }: { popup: DockPopup }) {
  const { workspace, meId, online, connected } = useChat()
  const navigate = useNavigate()
  const { channelId, collapsed, attention, focus } = popup
  const detail = useQuery(channelQuery(channelId))
  const summary = useQuery({
    ...conversationsQuery(workspace.id),
    select: (d) => d.conversations.find((c) => c.id === channelId),
  }).data
  const channel = summary ?? detail.data?.channel
  const composer = useRef<ComposerHandle>(null)
  const toggleButton = useRef<HTMLButtonElement>(null)
  const [fine] = useState(() => matchMedia("(pointer: fine)").matches)

  // Deleted, or no longer ours to see: nothing to show.
  const gone =
    detail.error instanceof ApiError && (detail.error.status === 404 || detail.error.status === 403)
  useEffect(() => {
    if (gone) dock.close(workspace.id, channelId)
  }, [gone, workspace.id, channelId])

  // Opened from a notification: straight to the message box (not on touch screens, where it
  // would throw up the keyboard).
  useEffect(() => {
    if (focus && fine) composer.current?.focus()
  }, [focus, fine])

  const direct = channel?.kind === "direct"
  const other = channel?.otherUser ?? null
  const self = other?.id === meId
  const name = direct ? (other?.name ?? "Direct message") : (channel?.name ?? "Conversation")
  const unread = summary?.unread ?? 0

  const toggle = () => dock.toggle(workspace.id, channelId)
  const openInChat = () => {
    dock.close(workspace.id, channelId)
    void navigate({
      to: "/w/$slug/chat/$channelId",
      params: { slug: workspace.slug, channelId },
    })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // Escape inside a menu or dialog opened from here (portalled elsewhere) is theirs.
    if (e.key !== "Escape" || e.defaultPrevented || collapsed) return
    if (!e.currentTarget.contains(e.target as Node)) return
    e.preventDefault()
    dock.collapse(workspace.id, channelId)
    toggleButton.current?.focus()
  }

  return (
    <section
      aria-label={direct ? `Chat with ${name}` : `#${name} chat`}
      data-collapsed={collapsed || undefined}
      data-attention={collapsed && attention ? attention : undefined}
      onKeyDown={onKeyDown}
      className={cn(
        "pointer-events-auto relative flex flex-col overflow-hidden rounded-t-xl border border-b-0 border-border bg-popover text-popover-foreground shadow-xl",
        "h-[70dvh] w-full md:h-[min(28rem,calc(100dvh-4rem))] md:w-80",
        // Collapsing slides the popup down until only its header shows: no layout change, so
        // neighbours never move, and the conversation keeps its scroll position.
        "transition-[translate] duration-300 ease-drawer motion-reduce:transition-none",
        collapsed ? "translate-y-[calc(100%-2.5rem)]" : "translate-y-0",
        "animate-in fade-in-0 motion-safe:slide-in-from-bottom motion-reduce:duration-150",
      )}
    >
      <header
        className={cn(
          "relative flex h-10 shrink-0 items-center gap-0.5 pr-1",
          !collapsed && "border-b border-border",
        )}
      >
        {/* Channel chatter while collapsed: a wash of colour sweeps the bar and a message dot
            hops beside the name, replayed (by key) for every message. */}
        {collapsed && attention ? (
          <span
            key={attention}
            aria-hidden
            className="pointer-events-none absolute inset-0 animate-dock-glow bg-[linear-gradient(105deg,transparent_20%,color-mix(in_oklab,var(--info)_16%,transparent)_45%,color-mix(in_oklab,var(--info)_22%,transparent)_55%,transparent_80%)] bg-[length:250%_100%] motion-reduce:animate-dock-tint"
          />
        ) : null}
        <button
          ref={toggleButton}
          type="button"
          aria-expanded={!collapsed}
          title={collapsed ? "Expand" : "Collapse"}
          onClick={toggle}
          className="relative flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-tl-xl pr-1 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {direct && other ? (
            <span className="relative shrink-0">
              <Avatar name={other.name} src={other.avatarUrl} className="size-6 text-[10px]" />
              {(self ? connected : online.has(other.id)) && <OnlineDot className="size-2" />}
            </span>
          ) : (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5">
              {channel?.visibility === "private" ? (
                <Lock aria-label="Private channel" />
              ) : (
                <Hash aria-hidden />
              )}
            </span>
          )}
          <span
            className={cn(
              "min-w-0 truncate text-[13px]",
              collapsed && unread > 0 ? "font-semibold" : "font-medium",
            )}
          >
            {name}
            {self && <span className="font-normal text-muted-foreground"> (you)</span>}
          </span>
          {collapsed && attention ? (
            <span
              key={attention}
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-info opacity-0 animate-dock-blip motion-reduce:animate-none"
            />
          ) : null}
          {collapsed && (
            <UnreadPill count={unread} alert={direct || (summary?.mentions ?? 0) > 0} />
          )}
        </button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={collapsed ? "Expand" : "Collapse"}
          title={collapsed ? "Expand" : "Collapse"}
          onClick={toggle}
        >
          {collapsed ? <ChevronUp /> : <Minus />}
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label="Open in chat"
          title="Open in chat"
          onClick={openInChat}
        >
          <Maximize2 />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label="Close"
          title="Close"
          onClick={() => dock.close(workspace.id, channelId)}
        >
          <X />
        </Button>
      </header>
      {/* Off screen while collapsed, and out of reach of Tab and screen readers. */}
      <div inert={collapsed} className="flex min-h-0 flex-1 flex-col">
        {detail.data ? (
          <ConversationBody
            detail={detail.data}
            surface={`popup:${channelId}`}
            active={!collapsed}
            compact
            composerRef={composer}
            autoFocus={!!focus && fine}
          />
        ) : detail.isError && !gone ? (
          <div className="flex flex-1 items-center justify-center p-4">
            <FormError message={errorMessage(detail.error)} />
          </div>
        ) : (
          <div role="status" aria-label="Loading conversation" className="flex flex-1 flex-col">
            <MessagesSkeleton rows={2} />
            <div className="px-2 pb-2">
              <Skeleton className="h-10 rounded-xl" />
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
