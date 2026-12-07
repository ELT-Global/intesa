import { createFileRoute } from "@tanstack/react-router"
import { Conversation } from "@/components/chat/conversation"

// `at` is the seq of a message to scroll to and mark (from search); it is dropped once shown.
type RouteSearch = { at?: number }

export const Route = createFileRoute("/_app/w/$slug/chat/$channelId")({
  validateSearch: (search: Record<string, unknown>): RouteSearch => {
    const at = Number(search.at)
    return { at: Number.isInteger(at) && at >= 0 && search.at !== undefined ? at : undefined }
  },
  component: ConversationPage,
})

function ConversationPage() {
  const { channelId } = Route.useParams()
  const { at } = Route.useSearch()
  // Keyed so each conversation starts with its own scroll position, draft and state.
  return <Conversation key={channelId} channelId={channelId} at={at} />
}
