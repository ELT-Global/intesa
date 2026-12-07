import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Hash, Lock, Paperclip, X } from "lucide-react"
import { errorMessage } from "@/components/page"
import { Skeleton } from "@/components/skeleton"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import type { ChatSearchResult } from "@/lib/chat/api"
import { filesLabel, matchingFiles } from "@/lib/chat/attachments"
import { previewText, snippet } from "@/lib/chat/mentions"
import { useChat } from "@/lib/chat/provider"
import { chatSearchQuery } from "@/lib/chat/queries"
import { membersQuery } from "@/lib/queries"
import { dateTime, timeAgo } from "@/lib/time"

/** Messages matching the chat search, newest first; picking one opens it in its conversation. */
export function SearchResults({ query, onClose }: { query: string; onClose: () => void }) {
  const { workspace } = useChat()
  const navigate = useNavigate()
  const { data, isPending, isError, error, isFetching } = useQuery(
    chatSearchQuery(workspace.id, query),
  )
  const members = useQuery(membersQuery(workspace.id)).data ?? []
  const nameOf = (id: string) => members.find((m) => m.userId === id)?.name

  function open(result: ChatSearchResult) {
    onClose()
    void navigate({
      to: "/w/$slug/chat/$channelId",
      params: { slug: workspace.slug, channelId: result.channel.id },
      search: { at: result.message.seq },
      // The conversation scrolls to the message itself (see ConversationView).
      resetScroll: false,
    })
  }

  return (
    <section aria-label="Search results" className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
          Results for “{query}”
          {data && !isPending && (
            <span className="ml-2 font-normal text-muted-foreground">
              {data.length === 50 ? "50+" : data.length}
            </span>
          )}
        </h2>
        <Button variant="ghost" size="sm" icon aria-label="Close search" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={isFetching || undefined}>
        {isPending ? (
          <div className="flex flex-col gap-3 p-4" role="status" aria-label="Searching">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        ) : isError ? (
          <p className="p-6 text-center text-sm text-destructive-foreground">
            {errorMessage(error)}
          </p>
        ) : data.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium">No messages match.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Search looks at message text and file names in conversations you can read.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border/70">
            {data.map((result) => {
              const { message, channel } = result
              const files = matchingFiles(message.attachments, query)
              // A message of files alone shows them in place of text.
              const text =
                previewText(message.body, nameOf) ||
                (files.length
                  ? ""
                  : filesLabel(message.attachments.length, message.attachments[0]?.name ?? null))
              const part = snippet(text, query)
              const where =
                channel.kind === "direct"
                  ? (channel.otherUser?.name ?? "Direct message")
                  : channel.name
              return (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => open(result)}
                    className="flex w-full cursor-pointer gap-2.5 px-4 py-3 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <Avatar name={message.author.name} src={message.author.avatarUrl} size="lg" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2 text-xs">
                        <span className="font-medium text-foreground">{message.author.name}</span>
                        <span className="inline-flex min-w-0 items-center gap-0.5 truncate text-muted-foreground [&_svg]:size-3">
                          {channel.kind === "direct" ? (
                            "in a direct message with "
                          ) : channel.visibility === "private" ? (
                            <Lock aria-label="Private" />
                          ) : (
                            <Hash aria-hidden />
                          )}
                          {where}
                        </span>
                        <time
                          dateTime={message.createdAt}
                          title={dateTime(message.createdAt)}
                          className="ml-auto shrink-0 text-[11px] text-subtle-foreground"
                        >
                          {timeAgo(message.createdAt)}
                        </time>
                      </span>
                      {text && (
                        <span className="mt-0.5 line-clamp-2 block text-[13px] text-foreground/90">
                          {part.before}
                          {part.match && (
                            <mark className="rounded-sm bg-warning/20 px-px text-foreground">
                              {part.match}
                            </mark>
                          )}
                          {part.after}
                        </span>
                      )}
                      {files.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {files.map((file) => {
                            const name = snippet(file.name, query, 40)
                            return (
                              <span
                                key={file.id}
                                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/30 px-1.5 py-0.5 text-xs text-foreground/90 [&_svg]:size-3 [&_svg]:shrink-0"
                              >
                                <Paperclip aria-label="File" className="text-muted-foreground" />
                                <span className="truncate">
                                  {name.before}
                                  <mark className="rounded-sm bg-warning/20 px-px text-foreground">
                                    {name.match}
                                  </mark>
                                  {name.after}
                                </span>
                              </span>
                            )
                          })}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
