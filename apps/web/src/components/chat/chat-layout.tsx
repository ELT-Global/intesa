import { Outlet, useParams } from "@tanstack/react-router"
import { MessagesSquare, Plus } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { CreateChannelDialog } from "./channel-dialogs"
import { ChatSidebar } from "./chat-sidebar"
import { SearchResults } from "./search-results"

// Message search starts by itself once this much has been typed and typing pauses.
const SEARCH_MIN = 2
const SEARCH_DEBOUNCE_MS = 350

/**
 * The chat page: conversations on the left, the open one (or search results) on the right.
 * Below md only one of the two is shown: the list at /chat, the conversation at /chat/$id.
 */
export function ChatLayout() {
  const channelId = useParams({ strict: false, select: (p) => p.channelId })
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")

  useEffect(() => {
    const q = search.trim()
    if (q.length < SEARCH_MIN) {
      setQuery((current) => (q === "" || current.length >= SEARCH_MIN ? "" : current))
      return
    }
    const timer = setTimeout(() => setQuery(q), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  const searching = query !== ""
  const closeSearch = () => {
    setSearch("")
    setQuery("")
  }

  return (
    <div className="flex min-h-0 flex-1">
      <ChatSidebar
        search={search}
        onSearchChange={setSearch}
        onSearchSubmit={() => setQuery(search.trim())}
        activeChannelId={channelId}
        className={cn(channelId || searching ? "max-md:hidden" : "max-md:flex-1")}
      />
      <div
        className={cn("flex min-w-0 flex-1 flex-col", !channelId && !searching && "max-md:hidden")}
      >
        {searching ? <SearchResults query={query} onClose={closeSearch} /> : <Outlet />}
      </div>
    </div>
  )
}

/** Desktop /chat with nothing open. */
export function ChatEmptyState() {
  const [createOpen, setCreateOpen] = useState(false)
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <MessagesSquare aria-hidden className="size-6 text-muted-foreground" />
      <h2 className="mt-1 text-sm font-medium">Pick a conversation.</h2>
      <p className="max-w-xs text-xs text-muted-foreground">
        Choose a channel or a person on the left, or start a channel for a topic.
      </p>
      <Button size="sm" className="mt-2" onClick={() => setCreateOpen(true)}>
        <Plus />
        New channel
      </Button>
      <CreateChannelDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  )
}
