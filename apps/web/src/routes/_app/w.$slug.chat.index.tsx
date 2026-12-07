import { createFileRoute } from "@tanstack/react-router"
import { ChatEmptyState } from "@/components/chat/chat-layout"

export const Route = createFileRoute("/_app/w/$slug/chat/")({
  component: ChatEmptyState,
})
