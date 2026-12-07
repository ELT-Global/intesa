import type { ChatAttachment } from "@intesa/api/schemas"
import { z } from "zod"
import { confirmDestructive } from "../../io/prompt"
import { CliError, prefixed } from "../../output/errors"
import { type Ctx, defineCommand } from "../../registry/define"
import { ACCEPTED, attachFlag, checkChatFiles, discardUploads, uploadChatFile } from "./files"
import {
  bodyFlags,
  chatLinks,
  conversationArg,
  findConversation,
  findMessage,
  messageArg,
  messageBlock,
  messageBody,
  peopleNames,
  type ShownMessage,
  titleOf,
} from "./shared"

const textArg = {
  name: "text",
  description: "The message (Markdown); or use -b or -F",
} as const

// The server's refusal, with what to do about it.
function explained(err: unknown, hint?: string): never {
  if (hint && err instanceof CliError && err.code === "FORBIDDEN") {
    throw new CliError(err.message, { code: err.code, exitCode: err.exitCode, hint })
  }
  throw err
}

const showMessage = async (ctx: Ctx, m: ShownMessage) =>
  `${messageBlock(ctx, m, { names: await peopleNames(ctx, [m]) })}${m.url}\n`

export const send = defineCommand({
  name: "send",
  summary: "Send a message",
  description:
    "Send a message to a channel you are in, or to a person (their direct conversation, started\n" +
    "if need be). The text is Markdown, from the argument, -b, or -F (- for stdin). Mention\n" +
    "people as <@me>, <@email> or <@Name>; they are sent as <@userId>, and an unknown or\n" +
    "ambiguous person stops the send. Task keys like WEB-12 are linked by the server. A retried\n" +
    "send is not posted twice.\n\n" +
    "--attach FILE (-A, repeatable) sends files with the message, which then needs no text.\n" +
    `Chat takes ${ACCEPTED}.\n` +
    "Every file is checked before any is uploaded; if the upload or the send fails, the files\n" +
    "already uploaded are removed again.",
  args: [conversationArg, textArg],
  flags: z.object({ ...bodyFlags, attach: attachFlag }),
  context: ["workspace"],
  output: "chatMessage",
  examples: [
    'intesa chat send general "WEB-12 is ready for review, <@mei@example.com>"',
    'intesa chat send @mei@example.com -b "Can you look at WEB-12?"',
    'intesa chat send general "Crash on login" -A screenshot.png -A crash.log',
    "intesa chat send release -F notes.md --json --fields id,url",
  ],
  async run(ctx, { conversation: ref, text }, flags) {
    const files = checkChatFiles(ctx, flags.attach)
    const body = await messageBody(ctx, text, flags, {
      blank: files.length > 0 ? "missing" : undefined,
    })
    const conversation = await findConversation(ctx, ref, { open: true })
    const hint =
      conversation.kind === "channel"
        ? `Join it first with \`intesa channel join ${conversation.name}\`.`
        : undefined
    const http = await ctx.http()
    const uploaded: ChatAttachment[] = []
    try {
      for (const file of files) {
        uploaded.push(
          await uploadChatFile(http, conversation.id, file).catch((err) =>
            explained(err instanceof CliError ? prefixed(file.name, err) : err, hint),
          ),
        )
      }
      const res = await http.client.api.chat.channels[":channelId"].messages
        .$post({
          param: { channelId: conversation.id },
          // The server returns the first message for a clientId it has seen, so a send the
          // client retries after a lost response is not posted twice.
          json: {
            body,
            clientId: crypto.randomUUID(),
            ...(uploaded.length > 0 && { attachmentIds: uploaded.map((a) => a.id) }),
          },
        })
        .catch((err) => explained(err, hint))
      const { message } = await res.json()
      ctx.done(`Sent to ${titleOf(conversation)}`)
      return (await chatLinks(ctx)).message(message)
    } catch (err) {
      if (uploaded.length > 0) await discardUploads(ctx, http, uploaded)
      throw err
    }
  },
  human: showMessage,
})

export const edit = defineCommand({
  name: "edit",
  summary: "Change one of your messages",
  description:
    "Replace the text of a message you sent, with the same input and mentions as `chat send`.\n" +
    'Only the author can edit a message. A message with files may lose its text (-b "").',
  args: [messageArg, textArg],
  flags: z.object(bodyFlags),
  context: ["workspace"],
  output: "chatMessage",
  examples: [
    'intesa chat edit 6f1c2d3e-0000-4000-8000-000000000000 "Fixed in WEB-14 instead"',
    "intesa chat edit https://pm.example.com/w/acme/chat/<id>?at=12 -F message.md",
    'intesa chat edit 6f1c2d3e-0000-4000-8000-000000000000 -b ""',
  ],
  async run(ctx, { message: ref, text }, flags) {
    const body = await messageBody(ctx, text, flags, { blank: "allowed" })
    const { id } = await findMessage(ctx, ref)
    const { client } = await ctx.http()
    const res = await client.api.chat.messages[":messageId"]
      .$patch({ param: { messageId: id }, json: { body } })
      .catch((err) => {
        if (!body && err instanceof CliError && err.code === "VALIDATION_ERROR") {
          throw new CliError(err.message, {
            code: err.code,
            exitCode: err.exitCode,
            hint: "Only a message with files can be left without text.",
          })
        }
        return explained(err, "You can only edit messages you sent.")
      })
    const { message } = await res.json()
    ctx.done("Edited the message")
    return (await chatLinks(ctx)).message(message)
  },
  human: showMessage,
})

export const remove = defineCommand({
  name: "delete",
  summary: "Delete a message",
  description:
    "Delete a message for everyone. Authors delete their own; workspace owners can delete\n" +
    "anyone's. It cannot be undone. Asks first on a terminal; otherwise --yes is required.",
  args: [messageArg],
  context: ["workspace"],
  output: "deleted",
  examples: ["intesa chat delete 6f1c2d3e-0000-4000-8000-000000000000 --yes"],
  async run(ctx, { message: ref }) {
    const { id, message, conversation } = await findMessage(ctx, ref)
    await confirmDestructive(
      ctx,
      message && conversation
        ? `Delete ${message.author.name}'s message ${message.seq} in ${titleOf(conversation)}?`
        : `Delete message ${id}?`,
    )
    const { client } = await ctx.http()
    await client.api.chat.messages[":messageId"]
      .$delete({ param: { messageId: id } })
      .catch((err) =>
        explained(err, "Only the author of a message or a workspace owner can delete it."),
      )
    ctx.done("Deleted the message")
    return { id, deleted: true }
  },
  human: () => "",
})
