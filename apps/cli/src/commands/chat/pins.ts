import { CHAT_PINS_MAX } from "@intesa/api/schemas"
import { CliError } from "../../output/errors"
import { section } from "../../output/render"
import { type Ctx, defineCommand } from "../../registry/define"
import {
  chatLinks,
  conversationArg,
  findConversation,
  findMessage,
  messageArg,
  messageBlock,
  peopleNames,
  type Shown,
  type ShownMessage,
  titleOf,
} from "./shared"

// Pinned messages: pinning, unpinning and listing them.

const showMessage = async (ctx: Ctx, m: ShownMessage) =>
  `${messageBlock(ctx, m, { names: await peopleNames(ctx, [m]) })}${m.url}\n`

const JOIN_HINT =
  "Only people who can write in the conversation can pin; join a channel with `intesa channel join NAME`."

async function setPinned(ctx: Ctx, ref: string, pinned: boolean) {
  const { id } = await findMessage(ctx, ref)
  const { client } = await ctx.http()
  const route = client.api.chat.messages[":messageId"].pin
  const param = { param: { messageId: id } }
  const res = await (pinned ? route.$put(param) : route.$delete(param)).catch((err) => {
    if (err instanceof CliError && err.code === "FORBIDDEN") {
      throw new CliError(err.message, { code: err.code, exitCode: err.exitCode, hint: JOIN_HINT })
    }
    throw err
  })
  const { message } = await res.json()
  return (await chatLinks(ctx)).message(message)
}

export const pin = defineCommand({
  name: "pin",
  summary: "Pin a message",
  description:
    "Pin a message to its conversation, for everyone in it; anyone who can write there may.\n" +
    `A conversation holds at most ${CHAT_PINS_MAX} pins. Pinning a pinned message keeps who\n` +
    "pinned it and when. `chat pins` lists them.",
  args: [messageArg],
  context: ["workspace"],
  output: "chatMessage",
  examples: [
    "intesa chat pin 6f1c2d3e-0000-4000-8000-000000000000",
    "intesa chat pin https://pm.example.com/w/acme/chat/<id>?at=12",
  ],
  async run(ctx, { message: ref }) {
    const message = await setPinned(ctx, ref, true)
    ctx.done(`Pinned message ${message.seq}`)
    return message
  },
  human: showMessage,
})

export const unpin = defineCommand({
  name: "unpin",
  summary: "Unpin a message",
  description:
    "Take a message's pin away, whoever pinned it; anyone who can write in the conversation\n" +
    "may. Unpinning a message that is not pinned changes nothing.",
  args: [messageArg],
  context: ["workspace"],
  output: "chatMessage",
  examples: ["intesa chat unpin 6f1c2d3e-0000-4000-8000-000000000000"],
  async run(ctx, { message: ref }) {
    const message = await setPinned(ctx, ref, false)
    ctx.done(`Unpinned message ${message.seq}`)
    return message
  },
  human: showMessage,
})

// The JSON is the messages; the conversation rides along on the array for the header.
type Pins = ShownMessage[] & { conversation: Shown<{ id: string; title: string }> }

export const pins = defineCommand({
  name: "pins",
  summary: "List a conversation's pinned messages",
  description:
    "List the messages pinned in a conversation, the most recently pinned first, with who\n" +
    "pinned each and when (`pinned` in --json, with each message's `url`).",
  args: [conversationArg],
  context: ["workspace"],
  output: "chatMessage",
  paged: true,
  examples: [
    "intesa chat pins general",
    "intesa chat pins @mei@example.com --json --fields seq,author,body,pinned,url",
  ],
  async run(ctx, { conversation: ref }): Promise<Pins> {
    const conversation = await findConversation(ctx, ref, { open: false })
    const { client } = await ctx.http()
    const res = await client.api.chat.channels[":channelId"].pins.$get({
      param: { channelId: conversation.id },
    })
    const link = await chatLinks(ctx)
    return Object.assign((await res.json()).messages.map(link.message), {
      conversation: link.conversation({ id: conversation.id, title: titleOf(conversation) }),
    })
  },
  async human(ctx, messages) {
    const c = messages.conversation
    const head = section(ctx.mode, `Pinned in ${c.title}`, `${c.url}\n`)
    if (messages.length === 0) return `${head}\nNothing is pinned.\n`
    const names = await peopleNames(ctx, messages)
    return [head, ...messages.map((m) => messageBlock(ctx, m, { names }))].join("\n")
  },
})
