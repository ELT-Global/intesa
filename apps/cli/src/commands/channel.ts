import {
  CHANNEL_NAME_MAX,
  CHANNEL_NAME_PATTERN,
  type ChannelVisibility,
  normalizeChannelName,
} from "@intesa/api/schemas"
import { relativeTime } from "@intesa/task-query"
import { z } from "zod"
import { people } from "../client/candidates"
import { resolver } from "../client/resolve"
import { confirmDestructive } from "../io/prompt"
import { invalid, usageError } from "../output/errors"
import { rows, section } from "../output/render"
import { formatTable } from "../output/table"
import { type Ctx, defineCommand, defineGroup } from "../registry/define"
import {
  browseChannels,
  type ChannelDetail,
  channelArg,
  chatLinks,
  findChannel,
  getChannel,
} from "./chat/shared"
import { splitList, userIds } from "./task/shared"

type Detail = ChannelDetail["channel"]
type Viewed = Detail & {
  url: string
  joined: boolean
  canManage: boolean
  members: ChannelDetail["members"]
}

// The name as the server will store it, checked like the server checks it.
function channelName(raw: string) {
  const name = normalizeChannelName(raw)
  if (!name || name.length > CHANNEL_NAME_MAX || !CHANNEL_NAME_PATTERN.test(name)) {
    throw invalid(
      `invalid channel name "${raw}": use letters, numbers, dashes and underscores (at most ${CHANNEL_NAME_MAX})`,
    )
  }
  return name
}

async function viewed(ctx: Ctx, detail: ChannelDetail): Promise<Viewed> {
  const link = await chatLinks(ctx)
  return {
    ...link.conversation(detail.channel),
    joined: detail.joined,
    canManage: detail.canManage,
    members: detail.members,
  }
}

const shownChannel = async <C extends { id: string }>(ctx: Ctx, channel: C, joined: boolean) => ({
  ...(await chatLinks(ctx)).conversation(channel),
  joined,
})

function format(ctx: Ctx, c: Viewed) {
  const { mode } = ctx
  const creator = c.members.find((m) => m.id === c.createdBy)?.name
  const properties = [
    { name: "Visibility", value: c.visibility === "private" ? "private (invite only)" : "public" },
    { name: "Description", value: c.description ?? "—" },
    {
      name: "Created",
      value: `${mode.tty ? relativeTime(c.createdAt) : c.createdAt}${creator ? ` by ${creator}` : ""}`,
    },
    { name: "Joined", value: c.joined ? "yes" : "no" },
    { name: "You manage it", value: c.canManage ? "yes" : "no" },
  ]
  return [
    section(mode, `#${c.name}`, `${c.url}\n`),
    rows(mode, properties, ["name", "value"]),
    section(
      mode,
      `Members (${c.members.length})`,
      rows(
        mode,
        c.members.map((m) => ({ name: m.name, email: m.email })),
        ["name", "email"],
      ),
    ),
  ].join("\n")
}

const list = defineCommand({
  name: "list",
  aliases: ["ls"],
  summary: "List the channels you can see",
  description:
    "List the workspace's channels you can see: public ones, which anyone can join, and the\n" +
    "private ones you are in, with how many members each has and whether you are one.",
  context: ["workspace"],
  output: "channel",
  examples: ["intesa channel list", "intesa channel list --json --fields name,visibility,joined"],
  async run(ctx) {
    const link = await chatLinks(ctx)
    return (await browseChannels(ctx)).map(link.conversation)
  },
  human(ctx, channels) {
    if (channels.length === 0) {
      ctx.stderr("No channels yet.\n")
      return ""
    }
    const items = channels.map((c) => ({
      channel: `#${c.name}`,
      visibility: c.visibility,
      members: c.memberCount,
      joined: c.joined ? "yes" : "no",
      description: c.description ?? "",
    }))
    return formatTable(items, ["channel", "visibility", "members", "joined", "description"], {
      tty: ctx.mode.tty,
      width: ctx.mode.width,
      color: ctx.mode.color,
    })
  },
})

const view = defineCommand({
  name: "view",
  summary: "Show a channel and its members",
  description:
    "Show a channel: its visibility, description, who created it, whether you are in it and\n" +
    "may manage it (its creator and workspace owners can), and its members.",
  args: [channelArg],
  context: ["workspace"],
  output: "channelView",
  examples: ["intesa channel view general", "intesa channel view general --json --fields members"],
  run: async (ctx, { channel }) => viewed(ctx, await findChannel(ctx, channel)),
  human: format,
})

const memberFlag = z.array(z.string()).default([]).meta({
  short: "m",
  placeholder: "person",
  description: "Add a member: @me, an email or a name (repeatable, or comma-separated)",
  complete: people,
})

const create = defineCommand({
  name: "create",
  aliases: ["new"],
  summary: "Create a channel",
  description:
    "Create a channel, with you in it. Names are lower case letters, numbers, dashes and\n" +
    'underscores; spaces become dashes ("Design review" is #design-review). A public channel\n' +
    "is open to everyone in the workspace; a private one only to the people in it, who can\n" +
    "invite others.",
  args: [{ name: "name", required: true, description: "The channel's name" }],
  flags: z.object({
    private: z
      .boolean()
      .default(false)
      .meta({ description: "Only people in it can see it (default: public)" }),
    description: z
      .string()
      .optional()
      .meta({ short: "D", placeholder: "text", description: "What the channel is for" }),
    member: memberFlag,
  }),
  context: ["workspace"],
  output: "channel",
  examples: [
    'intesa channel create release -D "Release coordination"',
    "intesa channel create leads --private -m mei@example.com,@me --json --fields id,name,url",
  ],
  async run(ctx, { name: raw }, flags) {
    const name = channelName(raw)
    const memberIds = await userIds(ctx, splitList(flags.member))
    const { id: workspaceId } = await resolver(ctx).workspace()
    const { client } = await ctx.http()
    const res = await client.api.workspaces[":workspaceId"].chat.channels.$post({
      param: { workspaceId },
      json: {
        name,
        description: flags.description,
        visibility: flags.private ? "private" : "public",
        ...(memberIds.length > 0 && { memberIds }),
      },
    })
    const { channel } = await res.json()
    ctx.done(`Created #${channel.name}`)
    return shownChannel(ctx, channel, true)
  },
  human: (_ctx, channel) => `${channel.url}\n`,
})

const edit = defineCommand({
  name: "edit",
  summary: "Rename a channel, or change its description or visibility",
  description:
    "Change a channel's name, description (--no-description clears it) or who can see it.\n" +
    "Only its creator and workspace owners can.",
  args: [channelArg],
  flags: z.object({
    name: z.string().optional().meta({ placeholder: "name", description: "New name" }),
    description: z.string().nullable().optional().meta({
      short: "D",
      placeholder: "text",
      description: "New description; --no-description clears it",
    }),
    public: z.boolean().optional().meta({ description: "Make it public: anyone can join" }),
    private: z.boolean().optional().meta({ description: "Make it private: invite only" }),
  }),
  context: ["workspace"],
  output: "channel",
  examples: [
    "intesa channel edit release --name releases",
    'intesa channel edit leads --public -D "Open to all"',
  ],
  async run(ctx, { channel: ref }, flags) {
    if (flags.public && flags.private) throw usageError("--public and --private conflict")
    const visibility: ChannelVisibility | undefined = flags.public
      ? "public"
      : flags.private
        ? "private"
        : undefined
    const patch = {
      name: flags.name === undefined ? undefined : channelName(flags.name),
      description: flags.description,
      visibility,
    }
    if (Object.values(patch).every((v) => v === undefined)) {
      throw usageError("nothing to change: pass --name, --description, --public or --private")
    }
    const found = await findChannel(ctx, ref)
    const { client } = await ctx.http()
    const res = await client.api.chat.channels[":channelId"].$patch({
      param: { channelId: found.channel.id },
      json: patch,
    })
    const { channel } = await res.json()
    ctx.done(`Updated #${channel.name}`)
    return shownChannel(ctx, channel, found.joined)
  },
  human: () => "",
})

const remove = defineCommand({
  name: "delete",
  summary: "Delete a channel",
  description:
    "Delete a channel with all its messages, for everyone. Only its creator and workspace\n" +
    "owners can. It cannot be undone. Asks first on a terminal; otherwise --yes is required.",
  args: [channelArg],
  context: ["workspace"],
  output: "deleted",
  examples: ["intesa channel delete old-launch --yes"],
  async run(ctx, { channel: ref }) {
    const { channel } = await findChannel(ctx, ref)
    await confirmDestructive(ctx, `Delete #${channel.name} and all its messages for everyone?`)
    const { client } = await ctx.http()
    await client.api.chat.channels[":channelId"].$delete({ param: { channelId: channel.id } })
    ctx.done(`Deleted #${channel.name}`)
    return { id: channel.id, name: channel.name, deleted: true }
  },
  human: () => "",
})

const join = defineCommand({
  name: "join",
  summary: "Join a public channel",
  description:
    "Join a public channel, to post in it and get its messages. Private channels are invite\n" +
    "only: someone in one adds you with `intesa channel invite`.",
  args: [channelArg],
  context: ["workspace"],
  output: "channel",
  examples: ["intesa channel join general"],
  async run(ctx, { channel: ref }) {
    const found = await findChannel(ctx, ref)
    if (found.joined) {
      ctx.done(`You are already in #${found.channel.name}`)
      return shownChannel(ctx, found.channel, true)
    }
    const { client } = await ctx.http()
    const res = await client.api.chat.channels[":channelId"].join.$post({
      param: { channelId: found.channel.id },
    })
    const { channel } = await res.json()
    ctx.done(`Joined #${channel.name}`)
    return shownChannel(ctx, channel, true)
  },
  human: () => "",
})

const leave = defineCommand({
  name: "leave",
  summary: "Leave a channel",
  description:
    "Leave a channel. You can join a public one again; a private one needs an invitation, and\n" +
    "one nobody is left in is deleted.",
  args: [channelArg],
  context: ["workspace"],
  output: "channel",
  examples: ["intesa channel leave random"],
  async run(ctx, { channel: ref }) {
    const { channel, joined } = await findChannel(ctx, ref)
    if (!joined) {
      ctx.done(`You are not in #${channel.name}`)
      return shownChannel(ctx, channel, false)
    }
    const { client } = await ctx.http()
    await client.api.chat.channels[":channelId"].leave.$post({ param: { channelId: channel.id } })
    ctx.done(`Left #${channel.name}`)
    return shownChannel(ctx, { ...channel, memberCount: channel.memberCount - 1 }, false)
  },
  human: () => "",
})

const invite = defineCommand({
  name: "invite",
  aliases: ["add"],
  summary: "Add people to a channel",
  description:
    "Add workspace members to a channel you are in, private channels included. People already\n" +
    "in it are left as they are.",
  args: [
    channelArg,
    {
      name: "person",
      required: true,
      variadic: true,
      description: "@me, an email or a name; several, or comma-separated",
      complete: people,
    },
  ],
  context: ["workspace"],
  output: "channelView",
  examples: [
    "intesa channel invite leads mei@example.com",
    'intesa channel invite release "Una Ito" ben@example.com --json --fields name,members',
  ],
  async run(ctx, { channel: ref, person }) {
    const ids = await userIds(ctx, splitList(person))
    const found = await findChannel(ctx, ref)
    const { client } = await ctx.http()
    await client.api.chat.channels[":channelId"].members.$post({
      param: { channelId: found.channel.id },
      json: { userIds: ids },
    })
    const who = ids.length === 1 ? "1 person" : `${ids.length} people`
    ctx.done(`Added ${who} to #${found.channel.name}`)
    return viewed(ctx, await getChannel(ctx, found.channel.id))
  },
  human: format,
})

const kick = defineCommand({
  name: "remove",
  summary: "Remove someone from a channel",
  description:
    "Take someone out of a channel. Only its creator and workspace owners can remove others;\n" +
    "anyone can remove themselves (or use `channel leave`). Asks first on a terminal;\n" +
    "otherwise --yes is required.",
  args: [
    channelArg,
    {
      name: "person",
      required: true,
      description: "@me, an email or a name",
      complete: people,
    },
  ],
  context: ["workspace"],
  output: "deleted",
  examples: ["intesa channel remove leads mei@example.com --yes"],
  async run(ctx, { channel: ref, person }) {
    const member = await resolver(ctx).member(person === "me" ? "@me" : person)
    const { channel } = await findChannel(ctx, ref)
    await confirmDestructive(ctx, `Remove ${member.name} from #${channel.name}?`)
    const { client } = await ctx.http()
    await client.api.chat.channels[":channelId"].members[":userId"].$delete({
      param: { channelId: channel.id, userId: member.userId },
    })
    ctx.done(`Removed ${member.name} from #${channel.name}`)
    return { id: member.userId, name: member.name, email: member.email, deleted: true }
  },
  human: () => "",
})

export default defineGroup({
  name: "channel",
  summary: "List, create, join and manage chat channels",
  description:
    "Chat channels of the workspace. Public channels are open to every member; private ones\n" +
    "only to the people in them. A channel's creator and workspace owners rename, delete and\n" +
    "remove people from it; anyone in it can invite others. CHANNEL is its name (general, or\n" +
    "'#general' quoted), its id or its web link. Read and send messages with `intesa chat`.",
  commands: [list, view, create, edit, remove, join, leave, invite, kick],
  examples: [
    "intesa channel list",
    "intesa channel create release -D 'Release coordination'",
    "intesa channel invite release mei@example.com",
  ],
})
