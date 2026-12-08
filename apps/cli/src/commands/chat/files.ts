import { mkdirSync, statSync } from "node:fs"
import { basename, extname, join, resolve } from "node:path"
import {
  CHAT_ATTACHMENT_TYPES,
  CHAT_ATTACHMENTS_MAX,
  CHAT_SIZE_LIMITS,
  type ChatAttachment,
  type ChatMessage,
  chatAttachmentMaxBytes,
  chatAttachmentType,
} from "@intesa/api/schemas"
import { z } from "zod"
import { dryRunWrite, type Http } from "../../client/http"
import { pickOne } from "../../client/resolve"
import { confirmDestructive } from "../../io/prompt"
import { CliError, cliError, invalid, notFound, prefixed, usageError } from "../../output/errors"
import { type Ctx, defineCommand } from "../../registry/define"
import { attachmentUrl, fileSize, loadMessage, messageArg, titleOf } from "./shared"

// Files on chat messages: checking and uploading them for `chat send`, `chat download` and
// `chat detach`.

// --- Uploading ---------------------------------------------------------------------------------

export type LocalChatFile = { path: string; name: string; size: number }

const EXTENSIONS = Object.keys(CHAT_ATTACHMENT_TYPES)

// What chat takes, for help and errors.
export const ACCEPTED = `${EXTENSIONS.join(", ")}; up to ${CHAT_SIZE_LIMITS}, ${CHAT_ATTACHMENTS_MAX} per message`

export const attachFlag = z
  .array(z.string())
  .default([])
  .meta({
    short: "A",
    placeholder: "file",
    description: `Attach a file (repeatable, at most ${CHAT_ATTACHMENTS_MAX})`,
  })

// Everything the server would refuse without reading the bytes, for every file before any is
// sent: a missing file is a usage error, a type chat does not take or one too big a validation
// error, as on the server.
export function checkChatFiles(ctx: Ctx, paths: string[]): LocalChatFile[] {
  if (paths.length > CHAT_ATTACHMENTS_MAX) {
    throw invalid(`a message carries at most ${CHAT_ATTACHMENTS_MAX} files; ${paths.length} given`)
  }
  return paths.map((typed) => {
    const path = resolve(ctx.cwd, typed)
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(path)
    } catch {
      throw usageError(`${typed}: no such file`)
    }
    if (!stat.isFile()) throw usageError(`${typed}: not a file`)
    const name = basename(path)
    const mimeType = chatAttachmentType(name)
    if (!mimeType) {
      throw cliError(
        "VALIDATION_ERROR",
        `${name}: chat does not take ${extname(name) ? `${extname(name)} files` : "files without an extension"}`,
        `Chat takes ${ACCEPTED}.`,
      )
    }
    const max = chatAttachmentMaxBytes(mimeType)
    if (stat.size > max) {
      throw invalid(
        `${name}: files must be ${max / (1024 * 1024)} MB or smaller (it is ${fileSize(stat.size)})`,
      )
    }
    if (stat.size === 0) throw invalid(`${name}: the file is empty`)
    return { path, name, size: stat.size }
  })
}

// Uploads a file for a message about to be sent; it stays pending (seen by its uploader only)
// until a message lists it. No content type is sent: the server goes by the extension and
// checks the bytes.
export async function uploadChatFile(http: Http, channelId: string, file: LocalChatFile) {
  const body = new FormData()
  body.set("file", new File([await Bun.file(file.path).bytes()], file.name))
  const url = `${http.host}/api/chat/channels/${encodeURIComponent(channelId)}/attachments`
  const res = await http.request(url, { method: "POST", body })
  return ((await res.json()) as { attachment: ChatAttachment }).attachment
}

// Takes back uploads a failed send left pending, as far as it can; the server deletes what
// is left after a day.
export async function discardUploads(ctx: Ctx, http: Http, uploaded: ChatAttachment[]) {
  let left = 0
  for (const a of uploaded) {
    await http.client.api.chat.attachments[":attachmentId"]
      .$delete({ param: { attachmentId: a.id } })
      .catch(() => left++)
  }
  if (left > 0) {
    ctx.stderr(
      `warning: ${left} uploaded file${left === 1 ? " was" : "s were"} not removed; unsent files are deleted after a day\n`,
    )
  }
}

// --- Picking a message's files -------------------------------------------------------------------

// By attachment id, exact name, then name in any case.
function pickFile(message: ChatMessage, ref: string) {
  const files = message.attachments
  return pickOne(files, ref, {
    noun: "file",
    ids: (a) => [a.id],
    names: (a) => [a.name],
    label: (a) => `${a.name} (${a.id})`,
    exactCase: true,
    hint: `The message's files: ${files.map((a) => a.name).join(", ")}.`,
  })
}

function withFiles(message: ChatMessage) {
  if (message.attachments.length === 0) {
    throw notFound(`message ${message.seq} has no files`)
  }
  return message.attachments
}

// --- Downloading -------------------------------------------------------------------------------

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// A name from the server as a file name here: never a path, nothing Windows refuses, and
// distinct from the other files saved alongside it.
function localName(name: string, taken: Set<string>) {
  const plain =
    basename(name.replaceAll("\\", "/"))
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are unsafe in file names
      .replace(/[<>:"|?*\u0000-\u001f]/g, "_")
      .replace(/[. ]+$/, "") || "file"
  const safe = plain === "." || plain === ".." ? "file" : plain
  const ext = extname(safe)
  const stem = safe.slice(0, safe.length - ext.length)
  let candidate = safe
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`
  taken.add(candidate.toLowerCase())
  return candidate
}

export const download = defineCommand({
  name: "download",
  summary: "Download a message's files",
  description:
    "Save the files of a message to the current directory or to --output DIR (made if need\n" +
    "be), each under its own name. --name or --id picks one file (by name, or by its id from\n" +
    "--json); a single file may also be saved to --output PATH, or with `-o -` written to\n" +
    "stdout. An existing file is never replaced unless --force is given, and nothing is saved\n" +
    "when one would be.",
  args: [messageArg],
  flags: z.object({
    output: z.string().optional().meta({
      short: "o",
      placeholder: "path",
      description: "Directory to save to (- for stdout, one file only); default .",
    }),
    name: z
      .string()
      .optional()
      .meta({ placeholder: "file", description: "Only the file with this name" }),
    id: z
      .string()
      .optional()
      .meta({ placeholder: "id", description: "Only the file with this attachment id" }),
    force: z.boolean().default(false).meta({ description: "Replace existing files" }),
  }),
  context: ["workspace"],
  output: "chatDownload",
  examples: [
    "intesa chat download https://pm.example.com/w/acme/chat/<id>?at=12",
    "intesa chat download 6f1c2d3e-0000-4000-8000-000000000000 -o ~/Downloads --force",
    "intesa chat download <message> --name report.pdf -o - > report.pdf",
  ],
  async run(ctx, { message: ref }, flags) {
    if (flags.name !== undefined && flags.id !== undefined) {
      throw usageError("--name and --id conflict: pass one")
    }
    const { message } = await loadMessage(ctx, ref)
    const all = withFiles(message)
    const pick = flags.name ?? flags.id
    const files = pick === undefined ? all : [pickFile(message, pick)]
    const http = await ctx.http()
    const bytes = (a: ChatAttachment) => http.request(`${attachmentUrl(http.host, a)}?download=1`)

    if (flags.output === "-") {
      const [only] = files
      if (files.length > 1 || !only) {
        throw usageError(
          `message ${message.seq} has ${files.length} files; -o - writes one`,
          "Pick one with --name or --id, or save them to a directory.",
        )
      }
      await Bun.write(Bun.stdout, await bytes(only))
      return
    }

    const target = resolve(ctx.cwd, flags.output ?? ".")
    // One file may be saved under a path of its own; several go into a directory.
    const intoDirectory =
      files.length > 1 ||
      flags.output === undefined ||
      /[\\/]$/.test(flags.output) ||
      isDirectory(target)
    if (files.length > 1 && !isDirectory(target) && (await Bun.file(target).exists())) {
      throw usageError(`${target} is a file; several files need a directory`)
    }
    const taken = new Set<string>()
    const planned = files.map((a) => ({
      ...a,
      path: intoDirectory ? join(target, localName(a.name, taken)) : target,
    }))
    if (!flags.force) {
      const existing = []
      for (const p of planned) if (await Bun.file(p.path).exists()) existing.push(p.path)
      if (existing.length > 0) {
        throw new CliError(
          `${existing.join(", ")} already exist${existing.length === 1 ? "s" : ""}`,
          {
            code: "CONFLICT",
            exitCode: 6,
            hint: "Pass --force to replace, or -o to choose another directory.",
          },
        )
      }
    }
    if (ctx.globals.dryRun) {
      dryRunWrite(ctx, intoDirectory ? target : (planned[0]?.path ?? target), {
        files: planned.map((p) => ({ name: p.name, size: p.size, path: p.path })),
      })
    }
    if (intoDirectory && !isDirectory(target)) mkdirSync(target, { recursive: true })
    const saved = []
    for (const p of planned) {
      await Bun.write(p.path, await bytes(p))
      ctx.done(`Saved ${p.name} (${fileSize(p.size)}) to ${p.path}`)
      saved.push({ ...p, url: attachmentUrl(http.host, p), messageId: message.id })
    }
    return saved
  },
  human: () => "",
})

// --- Removing ----------------------------------------------------------------------------------

export const detach = defineCommand({
  name: "detach",
  summary: "Remove a file from a message",
  description:
    "Remove one file from a message, by its name or attachment id, for everyone. Authors\n" +
    "remove files from their own messages; workspace owners from anyone's. A message left\n" +
    "with neither text nor files is deleted. It cannot be undone. Asks first on a terminal;\n" +
    "otherwise --yes is required.",
  args: [
    messageArg,
    { name: "attachment", required: true, description: "The file's name or attachment id" },
  ],
  context: ["workspace"],
  output: "chatDetached",
  examples: [
    "intesa chat detach https://pm.example.com/w/acme/chat/<id>?at=12 old-draft.pdf",
    "intesa chat detach 6f1c2d3e-0000-4000-8000-000000000000 screenshot.png --yes",
  ],
  async run(ctx, { message: ref, attachment: fileRef }) {
    const { message, conversation } = await loadMessage(ctx, ref)
    withFiles(message)
    const file = pickFile(message, fileRef)
    // The server deletes a message that is left with nothing.
    const messageDeleted = !message.body.trim() && message.attachments.length === 1
    await confirmDestructive(
      ctx,
      `Remove ${file.name} from ${message.author.name}'s message ${message.seq} in ${titleOf(conversation)}?` +
        (messageDeleted ? " The message has nothing else, so it is deleted too." : ""),
    )
    const { client } = await ctx.http()
    await client.api.chat.attachments[":attachmentId"]
      .$delete({ param: { attachmentId: file.id } })
      .catch((err) => {
        if (err instanceof CliError && err.code === "FORBIDDEN") {
          throw new CliError(err.message, {
            code: err.code,
            exitCode: err.exitCode,
            hint: "Only the message's author or a workspace owner can remove its files.",
          })
        }
        throw err instanceof CliError ? prefixed(file.name, err) : err
      })
    ctx.done(
      messageDeleted
        ? `Removed ${file.name} and the message, which had nothing else`
        : `Removed ${file.name}`,
    )
    return { id: file.id, name: file.name, messageId: message.id, deleted: true, messageDeleted }
  },
  human: () => "",
})
