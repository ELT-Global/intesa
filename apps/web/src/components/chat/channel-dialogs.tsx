import { CHANNEL_NAME_PATTERN, normalizeChannelName } from "@intesa/api/schemas"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { Globe, Hash, Lock } from "lucide-react"
import { useId, useState } from "react"
import { errorMessage } from "@/components/page"
import { Button, buttonClass } from "@/components/ui/button"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Field, FormError } from "@/components/ui/field"
import { Input, Label, Textarea } from "@/components/ui/input"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { ApiError } from "@/lib/api"
import { type ChannelVisibility, type ChatChannel, chatApi, chatKeys } from "@/lib/chat/api"
import { useChat } from "@/lib/chat/provider"
import { browseChannelsQuery } from "@/lib/chat/queries"
import { membersQuery } from "@/lib/queries"
import { MemberPicker } from "./member-picker"

const VISIBILITY_HINT: Record<ChannelVisibility, string> = {
  public: "Anyone in the workspace can find and join",
  private: "Only invited people can see it; any member can invite",
}

function ChannelFields({
  name,
  setName,
  description,
  setDescription,
  visibility,
  setVisibility,
  nameError,
}: {
  name: string
  setName: (v: string) => void
  description: string
  setDescription: (v: string) => void
  visibility: ChannelVisibility
  setVisibility: (v: ChannelVisibility) => void
  nameError?: string | null
}) {
  const descriptionId = useId()
  const normalized = normalizeChannelName(name)
  const valid = normalized === "" || CHANNEL_NAME_PATTERN.test(normalized)
  return (
    <>
      <Field
        label="Name"
        placeholder="design-review"
        autoFocus
        required
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={nameError ?? (valid ? null : "Use letters, numbers, dashes and underscores")}
        hint={
          normalized ? (
            <span className="font-mono">#{normalized}</span>
          ) : (
            "Lower case; spaces become dashes."
          )
        }
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={descriptionId}>
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id={descriptionId}
          className="min-h-16"
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <SegmentedControl
          label="Visibility"
          value={visibility}
          onChange={setVisibility}
          segments={[
            { value: "public", label: "Public", icon: <Globe /> },
            { value: "private", label: "Private", icon: <Lock /> },
          ]}
        />
        <p className="text-xs text-muted-foreground">{VISIBILITY_HINT[visibility]}</p>
      </div>
    </>
  )
}

export function CreateChannelDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Create a channel"
        description="Channels are for a topic or a team."
        className="w-[min(30rem,calc(100vw-2rem))]"
      >
        {open && <CreateChannelForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function CreateChannelForm({ onDone }: { onDone: () => void }) {
  const { workspace, meId } = useChat()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const members = (useQuery(membersQuery(workspace.id)).data ?? []).filter((m) => m.userId !== meId)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [visibility, setVisibility] = useState<ChannelVisibility>("public")
  const [invited, setInvited] = useState<Set<string>>(new Set())
  const create = useMutation({
    mutationFn: () =>
      chatApi.createChannel(workspace.id, {
        name,
        description: description.trim() || undefined,
        visibility,
        memberIds: invited.size ? [...invited] : undefined,
      }),
    onSuccess: async (channel) => {
      await qc.invalidateQueries({ queryKey: chatKeys.conversations(workspace.id) })
      void qc.invalidateQueries({ queryKey: chatKeys.browse(workspace.id) })
      onDone()
      await navigate({
        to: "/w/$slug/chat/$channelId",
        params: { slug: workspace.slug, channelId: channel.id },
      })
    },
  })
  const nameTaken = create.error instanceof ApiError && create.error.status === 409
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        create.mutate()
      }}
    >
      <ChannelFields
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        visibility={visibility}
        setVisibility={setVisibility}
        nameError={nameTaken ? "A channel with that name already exists." : null}
      />
      {members.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">
            Add people <span className="font-normal text-muted-foreground">(optional)</span>
          </span>
          <MemberPicker
            label="People to add"
            members={members}
            selected={invited}
            onChange={setInvited}
          />
        </div>
      )}
      {!nameTaken && <FormError message={create.error ? errorMessage(create.error) : null} />}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          pending={create.isPending}
          disabled={!normalizeChannelName(name)}
        >
          Create channel
        </Button>
      </div>
    </form>
  )
}

export function EditChannelDialog({
  channel,
  open,
  onOpenChange,
}: {
  channel: ChatChannel
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Edit channel" className="w-[min(30rem,calc(100vw-2rem))]">
        {open && <EditChannelForm channel={channel} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function EditChannelForm({ channel, onDone }: { channel: ChatChannel; onDone: () => void }) {
  const { workspace } = useChat()
  const qc = useQueryClient()
  const [name, setName] = useState(channel.name ?? "")
  const [description, setDescription] = useState(channel.description ?? "")
  const [visibility, setVisibility] = useState<ChannelVisibility>(channel.visibility ?? "public")
  const save = useMutation({
    mutationFn: () =>
      chatApi.updateChannel(channel.id, {
        name,
        description: description.trim() || null,
        visibility,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) })
      void qc.invalidateQueries({ queryKey: chatKeys.conversations(workspace.id) })
      onDone()
    },
  })
  const nameTaken = save.error instanceof ApiError && save.error.status === 409
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <ChannelFields
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        visibility={visibility}
        setVisibility={setVisibility}
        nameError={nameTaken ? "A channel with that name already exists." : null}
      />
      {!nameTaken && <FormError message={save.error ? errorMessage(save.error) : null} />}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          pending={save.isPending}
          disabled={!normalizeChannelName(name)}
        >
          Save
        </Button>
      </div>
    </form>
  )
}

export function BrowseChannelsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Browse channels"
        description="Public channels, and the private ones you are in."
        className="w-[min(32rem,calc(100vw-2rem))]"
      >
        {open && <ChannelDirectory onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function ChannelDirectory({ onDone }: { onDone: () => void }) {
  const { workspace } = useChat()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [filter, setFilter] = useState("")
  const { data, isPending, error } = useQuery(browseChannelsQuery(workspace.id))
  const join = useMutation({
    mutationFn: (channelId: string) => chatApi.join(channelId),
    onSuccess: async (_, channelId) => {
      await qc.invalidateQueries({ queryKey: chatKeys.conversations(workspace.id) })
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) })
      onDone()
      await navigate({
        to: "/w/$slug/chat/$channelId",
        params: { slug: workspace.slug, channelId },
      })
    },
  })
  const q = normalizeChannelName(filter)
  const shown = (data ?? []).filter((c) => !q || (c.name ?? "").includes(q))
  return (
    <div className="flex flex-col gap-3">
      <Input
        aria-label="Filter channels"
        placeholder="Filter channels"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <FormError message={join.error ? errorMessage(join.error) : null} />
      <ul className="-mx-1 max-h-80 overflow-y-auto">
        {isPending ? (
          <li className="px-2 py-6 text-center text-xs text-muted-foreground">Loading…</li>
        ) : error ? (
          <li className="px-2 py-6 text-center text-xs text-destructive-foreground">
            {errorMessage(error)}
          </li>
        ) : shown.length === 0 ? (
          <li className="px-2 py-6 text-center text-xs text-muted-foreground">
            {data?.length ? "No matching channels." : "No channels yet."}
          </li>
        ) : (
          shown.map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-accent/50"
            >
              <span className="text-muted-foreground [&_svg]:size-4">
                {c.visibility === "private" ? <Lock aria-label="Private" /> : <Hash aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{c.name}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {c.memberCount} {c.memberCount === 1 ? "member" : "members"}
                  {c.description ? ` · ${c.description}` : ""}
                </div>
              </div>
              {c.joined ? (
                <Link
                  to="/w/$slug/chat/$channelId"
                  params={{ slug: workspace.slug, channelId: c.id }}
                  onClick={onDone}
                  aria-label={`Open #${c.name}`}
                  className={buttonClass("outline", "xs")}
                >
                  Open
                </Link>
              ) : (
                <Button
                  size="xs"
                  aria-label={`Join #${c.name}`}
                  pending={join.isPending && join.variables === c.id}
                  onClick={() => join.mutate(c.id)}
                >
                  Join
                </Button>
              )}
            </li>
          ))
        )}
      </ul>
    </div>
  )
}
