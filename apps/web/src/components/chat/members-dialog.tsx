import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { errorMessage } from "@/components/page"
import { Avatar } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { FormError } from "@/components/ui/field"
import { type ChannelDetail, chatApi, chatKeys } from "@/lib/chat/api"
import { useChat } from "@/lib/chat/provider"
import { membersQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { MemberPicker } from "./member-picker"

/** Who is in a channel; members can invite anyone in the workspace, managers can remove people. */
export function MembersDialog({
  detail,
  open,
  onOpenChange,
}: {
  detail: ChannelDetail
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { workspace, meId, online } = useChat()
  const qc = useQueryClient()
  const workspaceMembers = useQuery(membersQuery(workspace.id)).data ?? []
  const [invited, setInvited] = useState<Set<string>>(new Set())
  const inChannel = new Set(detail.members.map((m) => m.id))
  const candidates = workspaceMembers.filter((m) => !inChannel.has(m.userId))
  const channelId = detail.channel.id

  const refresh = () => qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) })
  const add = useMutation({
    mutationFn: () => chatApi.addMembers(channelId, [...invited]),
    onSuccess: async () => {
      setInvited(new Set())
      await refresh()
    },
  })
  const remove = useMutation({
    mutationFn: (userId: string) => chatApi.removeMember(channelId, userId),
    onSuccess: refresh,
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setInvited(new Set())
          add.reset()
          remove.reset()
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        title={`Members of #${detail.channel.name}`}
        description={`${detail.members.length} ${detail.members.length === 1 ? "person" : "people"}`}
        className="w-[min(30rem,calc(100vw-2rem))]"
      >
        <ul aria-label="Channel members" className="-mx-1 max-h-64 overflow-y-auto">
          {detail.members.map((m) => (
            <li key={m.id} className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
              <span className="relative">
                <Avatar name={m.name} src={m.avatarUrl} size="lg" />
                {online.has(m.id) && <OnlineDot />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">
                  {m.name}
                  {m.id === meId && (
                    <span className="font-normal text-muted-foreground"> (you)</span>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground">{m.email}</div>
              </div>
              {detail.canManage && m.id !== meId && (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Remove ${m.name}`}
                  pending={remove.isPending && remove.variables === m.id}
                  onClick={() => remove.mutate(m.id)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
        <FormError message={remove.error ? errorMessage(remove.error) : null} />
        {detail.joined && (
          <form
            className="mt-4 flex flex-col gap-2 border-t border-border pt-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (invited.size) add.mutate()
            }}
          >
            <span className="text-xs font-medium">Add people</span>
            <MemberPicker
              label="People to add"
              members={candidates}
              selected={invited}
              onChange={setInvited}
            />
            <FormError message={add.error ? errorMessage(add.error) : null} />
            <div className="flex justify-end">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                pending={add.isPending}
                disabled={invited.size === 0}
              >
                {invited.size > 1 ? `Add ${invited.size} people` : "Add to channel"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Green presence dot on an avatar; `className` sets the ring to match the surface behind. */
export function OnlineDot({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-success ring-2 ring-popover",
        className,
      )}
    >
      <span className="sr-only">Online</span>
    </span>
  )
}
