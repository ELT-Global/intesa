import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { Hash, Lock, Plus, Search, SquareStack, X } from "lucide-react"
import { useState } from "react"
import { Skeleton } from "@/components/skeleton"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import type { Member } from "@/lib/api"
import { type ChatChannelSummary, chatApi, chatKeys } from "@/lib/chat/api"
import { messagePreview } from "@/lib/chat/attachments"
import { useChat } from "@/lib/chat/provider"
import { conversationsQuery } from "@/lib/chat/queries"
import { membersQuery } from "@/lib/queries"
import { timeAgo } from "@/lib/time"
import { cn } from "@/lib/utils"
import { BrowseChannelsDialog, CreateChannelDialog } from "./channel-dialogs"
import { OnlineDot } from "./members-dialog"

/** Unread count pill: red when it includes a mention of you (or is a direct message). */
export function UnreadPill({ count, alert }: { count: number; alert: boolean }) {
  if (count <= 0) return null
  return (
    <span
      className={cn(
        "ml-auto inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums",
        alert ? "bg-destructive text-white" : "bg-muted text-subtle-foreground",
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only">{alert ? " unread mentions" : " unread"}</span>
    </span>
  )
}

export function ChatSidebar({
  search,
  onSearchChange,
  onSearchSubmit,
  activeChannelId,
  className,
}: {
  search: string
  onSearchChange: (value: string) => void
  onSearchSubmit: () => void
  activeChannelId?: string
  className?: string
}) {
  const { workspace } = useChat()
  const [createOpen, setCreateOpen] = useState(false)
  const [browseOpen, setBrowseOpen] = useState(false)
  const conversations = useQuery(conversationsQuery(workspace.id))
  const members = useQuery(membersQuery(workspace.id))
  const q = search.trim().toLowerCase()

  const channels = (conversations.data?.conversations ?? [])
    .filter((c) => c.kind === "channel" && (!q || (c.name ?? "").includes(q.replace(/^#/, ""))))
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))

  return (
    <aside
      aria-label="Conversations"
      className={cn(
        "flex min-h-0 flex-col border-border md:w-[300px] md:shrink-0 md:border-r",
        className,
      )}
    >
      <div className="shrink-0 border-b border-border p-2.5">
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            aria-label="Search chat"
            placeholder="Search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                onSearchSubmit()
              } else if (e.key === "Escape" && search) {
                e.preventDefault()
                onSearchChange("")
              }
            }}
            className="h-8 w-full rounded-lg border border-input bg-background pr-8 pl-8 text-sm shadow-xs/5 outline-none transition-shadow placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/24 dark:focus-visible:ring-ring/48 [&::-webkit-search-cancel-button]:hidden"
          />
          {search && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label="Clear search"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              onClick={() => onSearchChange("")}
            >
              <X />
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <section aria-labelledby="chat-channels">
          <div className="mt-3 mb-1 flex items-center gap-1 pr-0.5 pl-2">
            <h2 id="chat-channels" className="flex-1 text-xs text-muted-foreground">
              Channels
            </h2>
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label="Browse channels"
              title="Browse channels"
              onClick={() => setBrowseOpen(true)}
            >
              <SquareStack />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label="Create channel"
              title="Create channel"
              onClick={() => setCreateOpen(true)}
            >
              <Plus />
            </Button>
          </div>
          {conversations.isPending ? (
            <div className="flex flex-col gap-1 px-2">
              <Skeleton className="h-6" />
              <Skeleton className="h-6" />
            </div>
          ) : channels.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {q ? "No matching channels." : "No channels yet."}
            </p>
          ) : (
            <ul className="flex flex-col gap-px">
              {channels.map((c) => (
                <li key={c.id}>
                  <ChannelRow channel={c} active={c.id === activeChannelId} />
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="chat-people">
          <h2 id="chat-people" className="mt-5 mb-1.5 px-2 text-xs text-muted-foreground">
            People
          </h2>
          {members.isPending ? (
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          ) : (
            <People
              members={members.data ?? []}
              conversations={conversations.data?.conversations ?? []}
              filter={q}
              activeChannelId={activeChannelId}
            />
          )}
        </section>
      </div>
      <CreateChannelDialog open={createOpen} onOpenChange={setCreateOpen} />
      <BrowseChannelsDialog open={browseOpen} onOpenChange={setBrowseOpen} />
    </aside>
  )
}

function ChannelRow({ channel, active }: { channel: ChatChannelSummary; active: boolean }) {
  const { workspace } = useChat()
  const unread = channel.unread > 0
  return (
    <Link
      to="/w/$slug/chat/$channelId"
      params={{ slug: workspace.slug, channelId: channel.id }}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0",
        active
          ? "bg-accent text-foreground"
          : unread
            ? "text-foreground hover:bg-accent/60"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {channel.visibility === "private" ? (
        <Lock aria-label="Private" />
      ) : (
        <Hash aria-hidden className="text-muted-foreground" />
      )}
      <span className={cn("min-w-0 truncate", unread && "font-semibold")}>{channel.name}</span>
      <UnreadPill
        count={channel.mentions > 0 ? channel.mentions : channel.unread}
        alert={channel.mentions > 0}
      />
    </Link>
  )
}

function People({
  members,
  conversations,
  filter,
  activeChannelId,
}: {
  members: readonly Member[]
  conversations: readonly ChatChannelSummary[]
  filter: string
  activeChannelId?: string
}) {
  const { workspace, meId, online, connected } = useChat()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const directs = new Map(
    conversations
      .filter((c) => c.kind === "direct" && c.otherUser)
      .map((c) => [c.otherUser?.id as string, c]),
  )
  const nameOf = (id: string) => members.find((m) => m.userId === id)?.name

  const open = useMutation({
    mutationFn: (userId: string) => chatApi.openDirect(workspace.id, userId),
    onSuccess: async (channel) => {
      void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspace.id) })
      await navigate({
        to: "/w/$slug/chat/$channelId",
        params: { slug: workspace.slug, channelId: channel.id },
      })
    },
    meta: { errorNotice: "Couldn't open the conversation. Try again." },
  })

  // You first (notes to self), then whoever you talked to most recently, then by name.
  const people = members
    .filter(
      (m) =>
        !filter || m.name.toLowerCase().includes(filter) || m.email.toLowerCase().includes(filter),
    )
    .map((m) => ({ member: m, dm: directs.get(m.userId) }))
    .sort((a, b) => {
      if (a.member.userId === meId) return -1
      if (b.member.userId === meId) return 1
      const at = a.dm?.lastMessageAt ?? ""
      const bt = b.dm?.lastMessageAt ?? ""
      if (at !== bt) return bt.localeCompare(at)
      return a.member.name.localeCompare(b.member.name)
    })

  if (people.length === 0) {
    return <p className="px-2 py-1 text-xs text-muted-foreground">No matching people.</p>
  }

  return (
    <ul className="flex flex-col gap-1">
      {people.map(({ member, dm }) => {
        const self = member.userId === meId
        const isOnline = self ? connected : online.has(member.userId)
        const active = dm !== undefined && dm.id === activeChannelId
        const last = dm?.lastMessage
        const preview = last
          ? `${last.authorId === meId && !self ? "You: " : ""}${messagePreview(
              last.body,
              { count: last.attachmentCount, firstName: last.firstAttachmentName },
              nameOf,
            )}`
          : self
            ? "Notes to self"
            : member.email
        const name = self ? `${member.name} (you)` : member.name
        return (
          <li key={member.userId}>
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              aria-label={dm && dm.unread > 0 ? `${name}, ${dm.unread} unread` : name}
              disabled={open.isPending && open.variables === member.userId}
              onClick={() => {
                if (dm) {
                  void navigate({
                    to: "/w/$slug/chat/$channelId",
                    params: { slug: workspace.slug, channelId: dm.id },
                  })
                } else open.mutate(member.userId)
              }}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-lg border p-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-64",
                active
                  ? "border-border bg-accent"
                  : "border-transparent hover:border-border/70 hover:bg-accent/50",
              )}
            >
              <span className="relative shrink-0">
                <Avatar name={member.name} src={member.avatarUrl} className="size-9 text-xs" />
                {isOnline && <OnlineDot className="ring-background" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-[13px]",
                      dm && dm.unread > 0 ? "font-semibold" : "font-medium",
                    )}
                  >
                    {name}
                  </span>
                  {last && (
                    <time
                      dateTime={last.createdAt}
                      className="shrink-0 text-[10px] text-subtle-foreground"
                    >
                      {timeAgo(last.createdAt)}
                    </time>
                  )}
                </span>
                <span className="mt-0.5 flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {preview}
                  </span>
                  <UnreadPill count={dm?.unread ?? 0} alert />
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
