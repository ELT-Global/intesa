import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowLeft, Hash, Lock, LogOut, MoreHorizontal, Pencil, Trash2, Users } from "lucide-react"
import { useRef, useState } from "react"
import { ConfirmDialog } from "@/components/members/confirm-dialog"
import { errorMessage } from "@/components/page"
import { Avatar } from "@/components/ui/avatar"
import { Button, buttonClass } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { type ChannelDetail, chatApi } from "@/lib/chat/api"
import { applyChannelRemoved } from "@/lib/chat/cache"
import { useChat } from "@/lib/chat/provider"
import { cn } from "@/lib/utils"
import { EditChannelDialog } from "./channel-dialogs"
import { MembersDialog, OnlineDot } from "./members-dialog"
import { PinnedMessages } from "./pinned-messages"

export function ConversationHeader({ detail }: { detail: ChannelDetail }) {
  const { workspace, meId, online, connected } = useChat()
  const { channel } = detail
  const other = channel.otherUser
  const self = other?.id === meId

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
      <Link
        to="/w/$slug/chat"
        params={{ slug: workspace.slug }}
        aria-label="Back to conversations"
        className={cn(buttonClass("ghost", "sm", true), "md:hidden")}
      >
        <ArrowLeft />
      </Link>
      {channel.kind === "direct" && other ? (
        <>
          <span className="relative">
            <Avatar name={other.name} src={other.avatarUrl} size="lg" />
            {(self ? connected : online.has(other.id)) && <OnlineDot className="ring-background" />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-medium">
              {other.name}
              {self && <span className="font-normal text-muted-foreground"> (you)</span>}
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              {self ? "Notes to self" : online.has(other.id) ? "Online" : "Away"}
            </p>
          </div>
          <PinnedMessages detail={detail} />
        </>
      ) : (
        <>
          <span className="text-muted-foreground [&_svg]:size-4">
            {channel.visibility === "private" ? (
              <Lock aria-label="Private channel" />
            ) : (
              <Hash aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-medium">{channel.name}</h2>
            {channel.description && (
              <p className="truncate text-xs text-muted-foreground" title={channel.description}>
                {channel.description}
              </p>
            )}
          </div>
          <PinnedMessages detail={detail} />
          <ChannelActions detail={detail} />
        </>
      )}
    </header>
  )
}

function ChannelActions({ detail }: { detail: ChannelDetail }) {
  const { workspace } = useChat()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [membersOpen, setMembersOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const { channel } = detail

  const gone = async () => {
    applyChannelRemoved(qc, workspace.id, channel.id)
    await navigate({ to: "/w/$slug/chat", params: { slug: workspace.slug } })
  }
  const leave = useMutation({
    mutationFn: () => chatApi.leave(channel.id),
    onSuccess: gone,
    meta: { errorNotice: "Couldn't leave the channel. Try again." },
  })
  const remove = useMutation({
    mutationFn: () => chatApi.deleteChannel(channel.id),
    onSuccess: gone,
  })

  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        aria-label="Members"
        title="Members"
        onClick={() => setMembersOpen(true)}
      >
        <Users />
        <span className="tabular-nums">{detail.members.length}</span>
      </Button>
      {(detail.joined || detail.canManage) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={menuButton} variant="ghost" size="sm" icon aria-label="Channel options">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {detail.canManage && (
              <DropdownMenuItem onSelect={() => setEditOpen(true)}>
                <Pencil />
                Edit channel
              </DropdownMenuItem>
            )}
            {detail.joined && (
              <DropdownMenuItem onSelect={() => leave.mutate()}>
                <LogOut />
                Leave channel
              </DropdownMenuItem>
            )}
            {detail.canManage && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem destructive onSelect={() => setDeleteOpen(true)}>
                  <Trash2 />
                  Delete channel
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <MembersDialog detail={detail} open={membersOpen} onOpenChange={setMembersOpen} />
      <EditChannelDialog channel={channel} open={editOpen} onOpenChange={setEditOpen} />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open)
          if (!open) remove.reset()
        }}
        returnFocusRef={menuButton}
        title={`Delete #${channel.name}`}
        description="The channel and all of its messages are deleted for everyone. This cannot be undone."
        confirmLabel="Delete channel"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : null}
        onConfirm={() => remove.mutate()}
      />
    </div>
  )
}
