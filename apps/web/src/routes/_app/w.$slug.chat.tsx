import { createFileRoute } from "@tanstack/react-router"
import { ChatLayout } from "@/components/chat/chat-layout"

export const Route = createFileRoute("/_app/w/$slug/chat")({
  staticData: { title: "Chat", fullBleed: true, flush: true },
  head: () => ({ meta: [{ title: "Chat · Intesa" }] }),
  component: ChatLayout,
})
