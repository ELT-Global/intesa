import * as P from "@radix-ui/react-popover"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Pin, PinOff } from "lucide-react"
import { useState } from "react"
import { errorMessage } from "@/components/page"
import { Skeleton } from "@/components/skeleton"
import { menuAnimation } from "@/components/ui/animation"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { type ChannelDetail, type ChatMessage, chatApi, chatKeys } from "@/lib/chat/api"
import { filesLabel } from "@/lib/chat/attachments"
import { applyUpdated } from "@/lib/chat/cache"
import { previewText } from "@/lib/chat/mentions"
import { useChat } from "@/lib/chat/provider"
import { pinsQuery } from "@/lib/chat/queries"
import { membersQuery } from "@/lib/queries"
import { dateTime, timeAgo } from "@/lib/time"
import { cn } from "@/lib/utils"

/** Pins or unpins a message; open to anyone who can post in the conversation. */
export function usePinMessage() {
  const { workspace } = useChat()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ message, pinned }: { message: ChatMessage; pinned: boolean }) =>
      pinned ? chatApi.pin(message.id) : chatApi.unpin(message.id),
    onSuccess: (message) => {
      applyUpdated(qc, workspace.id, message)
      // Its pinCount moved; the socket says so too, but only to members.
      void qc.invalidateQueries({ queryKey: chatKeys.channel(message.channelId) })
    },
    meta: { errorNotice: "Couldn't change the pin. Try again." },
  })
}

/**
 * The header's "Pinned" button and the list it opens: pinned messages, most recently pinned
 * first, each opening the message in the conversation. Hidden while nothing is pinned.
 */
export function PinnedMessages({ detail }: { detail: ChannelDetail }) {
  const [open, setOpen] = useState(false)
  const count = detail.channel.pinCount
  // Kept while open, so unpinning the last one does not pull the list out from under you.
  if (count === 0 && !open) return null
  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Pinned messages (${count})`}
          title="Pinned messages"
        >
          <Pin />
          <span className="tabular-nums">{count}</span>
        </Button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          aria-label="Pinned messages"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            "z-50 flex max-h-[min(32rem,calc(100dvh-5rem))] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none",
            menuAnimation,
          )}
        >
          <PinList detail={detail} onClose={() => setOpen(false)} />
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}

function PinList({ detail, onClose }: { detail: ChannelDetail; onClose: () => void }) {
  const { workspace } = useChat()
  const navigate = useNavigate()
  const channelId = detail.channel.id
  const pins = useQuery(pinsQuery(channelId))
  const members = useQuery(membersQuery(workspace.id)).data
  const nameOf = (id: string) =>
    members?.find((m) => m.userId === id)?.name ?? detail.members.find((m) => m.id === id)?.name
  const pin = usePinMessage()
  const canUnpin = detail.joined

  function jump(message: ChatMessage) {
    onClose()
    void navigate({
      to: "/w/$slug/chat/$channelId",
      params: { slug: workspace.slug, channelId },
      search: { at: message.seq },
      // The conversation scrolls to the message itself (see ConversationView).
      resetScroll: false,
    })
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <Pin aria-hidden className="size-3.5 text-muted-foreground" />
        <h2 className="text-[13px] font-medium">Pinned messages</h2>
        {pins.data && (
          <span className="text-xs text-muted-foreground tabular-nums">{pins.data.length}</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {pins.isPending ? (
          <div className="flex flex-col gap-2 p-3" role="status" aria-label="Loading pins">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : pins.isError ? (
          <p className="p-4 text-center text-xs text-destructive-foreground">
            {errorMessage(pins.error)}
          </p>
        ) : pins.data.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No pinned messages. Pin one from its actions to keep it here.
          </p>
        ) : (
          <ul className="divide-y divide-border/70">
            {pins.data.map((message) => {
              const text = previewText(message.body, nameOf)
              const files = filesLabel(
                message.attachments.length,
                message.attachments[0]?.name ?? null,
              )
              const by = message.pinned?.by
              return (
                <li key={message.id} className="relative">
                  <button
                    type="button"
                    onClick={() => jump(message)}
                    className={cn(
                      "flex w-full cursor-pointer gap-2.5 py-2.5 pl-3 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      canUnpin ? "pr-11" : "pr-3",
                    )}
                  >
                    <Avatar name={message.author.name} src={message.author.avatarUrl} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2 text-xs">
                        <span className="truncate font-medium text-foreground">
                          {message.author.name}
                        </span>
                        <time
                          dateTime={message.createdAt}
                          title={dateTime(message.createdAt)}
                          className="shrink-0 text-[11px] text-subtle-foreground"
                        >
                          {timeAgo(message.createdAt)}
                        </time>
                      </span>
                      {text && (
                        <span className="mt-0.5 line-clamp-2 block text-[13px] text-foreground/90">
                          {text}
                        </span>
                      )}
                      {files && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {files}
                        </span>
                      )}
                      {message.pinned && (
                        <span className="mt-1 block truncate text-[11px] text-subtle-foreground">
                          {by ? `Pinned by ${by.name}` : "Pinned"} ·{" "}
                          <time dateTime={message.pinned.at} title={dateTime(message.pinned.at)}>
                            {timeAgo(message.pinned.at)}
                          </time>
                        </span>
                      )}
                    </span>
                  </button>
                  {canUnpin && (
                    <Button
                      variant="ghost"
                      size="xs"
                      icon
                      aria-label="Unpin message"
                      title="Unpin"
                      disabled={pin.isPending && pin.variables?.message.id === message.id}
                      onClick={() => pin.mutate({ message, pinned: false })}
                      className="absolute top-2 right-2"
                    >
                      <PinOff />
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </>
  )
}
