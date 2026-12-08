import type { ChatChannelSummary } from "@intesa/api/schemas"
import { useQuery } from "@tanstack/react-query"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { Hash, Lock, MessageCirclePlus } from "lucide-react"
import { Avatar } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { dock, isChatPath } from "@/lib/chat/dock"
import { useChat } from "@/lib/chat/provider"
import { conversationsQuery } from "@/lib/chat/queries"
import { UnreadPill } from "./chat-sidebar"

const RECENT = 8

/** Unread first, then the most recently active. */
export function recentConversations(
  conversations: readonly ChatChannelSummary[],
  limit = RECENT,
): ChatChannelSummary[] {
  return [...conversations]
    .sort((a, b) => {
      if (a.unread > 0 !== b.unread > 0) return a.unread > 0 ? -1 : 1
      return (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "")
    })
    .slice(0, limit)
}

/**
 * The button beside Chat in the sidebar: picks a recent conversation and opens it in a popup,
 * so you can answer without leaving the page. On the chat page, where popups step aside, it
 * opens the conversation there instead.
 */
export function ChatQuickOpen({ onNavigate }: { onNavigate?: () => void }) {
  const { workspace, meId } = useChat()
  const navigate = useNavigate()
  const onChat = useRouterState({ select: (s) => isChatPath(s.location.pathname) })
  const conversations = useQuery(conversationsQuery(workspace.id)).data?.conversations ?? []
  const recent = recentConversations(conversations)

  const openChat = (channelId?: string) => {
    onNavigate?.()
    void navigate(
      channelId
        ? { to: "/w/$slug/chat/$channelId", params: { slug: workspace.slug, channelId } }
        : { to: "/w/$slug/chat", params: { slug: workspace.slug } },
    )
  }
  const pick = (channelId: string) => {
    if (onChat) return openChat(channelId)
    // A phone's sidebar is a sheet over the page: close it so the popup is in view.
    onNavigate?.()
    dock.open(workspace.id, channelId, { focus: true })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Open a chat popup"
        title="Open a chat popup"
        className="touch-target inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground [&_svg]:size-3.5"
      >
        <MessageCirclePlus aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="right" className="w-64">
        <DropdownMenuLabel>{onChat ? "Open a conversation" : "Open in a popup"}</DropdownMenuLabel>
        {recent.length === 0 ? (
          <p className="px-2 py-1.5 text-[13px] text-muted-foreground">No conversations yet.</p>
        ) : (
          recent.map((c) => {
            const direct = c.kind === "direct"
            const self = direct && c.otherUser?.id === meId
            const name = direct
              ? `${c.otherUser?.name ?? "Direct message"}${self ? " (you)" : ""}`
              : (c.name ?? "Channel")
            return (
              <DropdownMenuItem
                key={c.id}
                onSelect={() => pick(c.id)}
                aria-label={c.unread > 0 ? `${name}, ${c.unread} unread` : name}
              >
                {direct && c.otherUser ? (
                  <Avatar
                    name={c.otherUser.name}
                    src={c.otherUser.avatarUrl}
                    className="size-5 text-[9px]"
                  />
                ) : (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground [&_svg]:size-3">
                    {c.visibility === "private" ? <Lock aria-hidden /> : <Hash aria-hidden />}
                  </span>
                )}
                <span
                  className={c.unread > 0 ? "min-w-0 truncate font-semibold" : "min-w-0 truncate"}
                >
                  {name}
                </span>
                <UnreadPill count={c.unread} alert={direct || c.mentions > 0} />
              </DropdownMenuItem>
            )
          })
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openChat()}>All conversations</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
