import { styleText } from "node:util"
import { project, toJson } from "./json"
import type { Mode } from "./mode"
import { formatTable, timestampText } from "./table"

const TASK = [
  "id",
  "key",
  "number",
  "projectId",
  "parentTaskId",
  "title",
  "body",
  "status",
  "priority",
  "size",
  "dueAt",
  "assignees",
  "tags",
  "subtaskCount",
  "subtaskDoneCount",
  "pullRequests",
  "createdAt",
  "updatedAt",
  "url",
] as const
// What `task view` adds to a summary: who reviewed and tested the task, each absent while
// unanswered and null for nobody.
const SIGNOFF = ["reviewedBy", "testedBy"] as const
// size is last: piped output is tab-separated, and scripts read it by position.
const TASK_COLUMNS = [
  "key",
  "status",
  "priority",
  "title",
  "assignees",
  "tags",
  "dueAt",
  "size",
] as const
const TOKEN = ["id", "name", "kind", "scope", "lastFour", "createdAt", "lastUsedAt", "expiresAt"]
const ACCOUNT = ["id", "name", "email", "avatarUrl", "totpEnabled"] as const
const PROJECT = ["id", "key", "name", "description", "workspaceId", "createdAt", "updatedAt", "url"]
const ARTIFACT = ["id", "name", "mimeType", "size", "createdAt", "updatedAt", "url"] as const

const BUG = [
  "id",
  "projectId",
  "number",
  "key",
  "title",
  "status",
  "tasks",
  "regressions",
  "fixedAt",
  "createdAt",
  "updatedAt",
  "url",
] as const

const INTERVIEW = [
  "id",
  "workspaceId",
  "kind",
  "candidateName",
  "candidateEmail",
  "position",
  "jobDescriptionUrl",
  "interviewer",
  "heldAt",
  "durationMinutes",
  "scores",
  "average",
  "experience",
  "experienceAverage",
  "resume",
  "createdAt",
  "updatedAt",
  "url",
] as const

const CHAT_MESSAGE = [
  "id",
  "channelId",
  "seq",
  "author",
  "body",
  "clientId",
  "createdAt",
  "editedAt",
  "mentions",
  "tasks",
  "embeds",
  "attachments",
  "pinned",
  "url",
] as const

const CHANNEL = [
  "id",
  "workspaceId",
  "name",
  "description",
  "visibility",
  "createdBy",
  "createdAt",
  "lastMessageAt",
  "lastSeq",
  "memberCount",
  "pinCount",
  "joined",
  "url",
] as const

type FieldSet = {
  // What --fields and `intesa schema` accept. JSON names are the API's own (camelCase).
  fields: readonly string[]
  // The default table; all fields when left out.
  columns?: readonly string[]
  // What -q prints of each row; the key, else the id, when left out.
  quiet?: string
}

// Named output shapes.
export const FIELD_SETS = {
  config: { fields: ["key", "value"] },
  apiToken: { fields: [...TOKEN, "current"] },
  // `token create`: the list shape plus the plaintext, which the server shows only once.
  newApiToken: { fields: ["token", ...TOKEN], columns: ["token"], quiet: "token" },
  // `auth token`.
  authToken: { fields: ["token"], quiet: "token" },
  account: { fields: ACCOUNT },
  // `me 2fa`: the account after disable, or where to enable it in the web app.
  twoFactor: { fields: [...ACCOUNT, "url"], columns: ["email", "totpEnabled"] },
  authStatus: {
    fields: [
      "host",
      "user",
      "name",
      "userId",
      "tokenId",
      "tokenName",
      "kind",
      "scope",
      "expiresAt",
      "lastUsedAt",
      "storage",
      "totpEnabled",
    ],
    columns: ["host", "user", "kind", "scope", "expiresAt", "storage", "totpEnabled"],
  },
  // `url` is the web app link for the item. Slugs are what other commands take.
  workspace: {
    fields: ["id", "name", "slug", "role", "github", "url"],
    columns: ["slug", "name", "role"],
    quiet: "slug",
  },
  project: { fields: PROJECT, columns: ["key", "name", "description"] },
  // `project view`: also top-level task counts per status and the custom field definitions.
  projectView: {
    fields: [...PROJECT, "taskCounts", "customFields"],
    columns: ["key", "name", "description", "taskCounts"],
  },
  // `github view`: the workspace's webhook (never its secret or token).
  github: { fields: ["url", "mergeBranch", "productionBranch", "tokenSet", "createdAt"] },
  // `github create`: the same, plus the secret, which the server shows only then.
  githubCreated: {
    fields: ["url", "secret", "mergeBranch", "productionBranch", "tokenSet", "createdAt"],
    quiet: "secret",
  },
  // `use`: what became the default, and the file it was written to.
  workspaceDefault: { fields: ["id", "slug", "file"], quiet: "slug" },
  projectDefault: { fields: ["id", "key", "file"] },
  // Task summaries as the API returns them, plus `url`.
  task: { fields: TASK, columns: TASK_COLUMNS },
  // `task view`: the API's task detail, plus `url`, the artifacts and (--history) history.
  taskDetail: {
    fields: [
      ...TASK,
      ...SIGNOFF,
      "project",
      "parent",
      "subtasks",
      "blockedBy",
      "blocks",
      "related",
      "customFields",
      "artifacts",
      "bug",
      "history",
    ],
    columns: ["key", "status", "title"],
  },
  // `task move` and its shorthands: also the subtasks left in another status.
  taskMove: { fields: [...TASK, "subtasksOutOfSync"], columns: TASK_COLUMNS },
  member: {
    fields: ["id", "userId", "name", "email", "avatarUrl", "role", "createdAt"],
    columns: ["name", "email", "role"],
  },
  tag: { fields: ["id", "name", "color"] },
  field: {
    fields: ["id", "projectId", "name", "type", "required", "options", "position"],
    columns: ["id", "name", "type", "required", "options"],
  },
  // `status`: the Home page's sections; each task carries its `key` and `url`.
  status: { fields: ["projects", "assigned", "dueSoon"] },
  // `week`: the Monday of the week, its bounds as ISO instants, then each person with their
  // tasks and the tasks they reviewed or tested (checks); every one carries its `url`.
  week: { fields: ["week", "from", "to", "people"] },
  // `url` is the artifact's own address under /api; a browser needs a web session to open it.
  artifact: { fields: ARTIFACT, columns: ["id", "name", "mimeType", "size", "updatedAt"] },
  // `artifact view`: also the text, for Markdown.
  artifactView: {
    fields: [...ARTIFACT, "content"],
    columns: ["id", "name", "mimeType", "size", "updatedAt", "content"],
  },
  // `artifact download`: also where the file went.
  artifactDownload: {
    fields: [...ARTIFACT, "path"],
    columns: ["id", "name", "mimeType", "size", "path"],
  },
  // What a delete, removal or revocation reports: the id, what people call it, `deleted: true`.
  deleted: { fields: ["id", "key", "name", "email", "deleted"] },
  // Bugs as the API lists them; `tasks` are the ones linked to the bug, oldest first.
  bug: { fields: BUG, columns: ["key", "status", "title"] },
  // `bug view` and `bug edit`: also the description.
  bugDetail: { fields: [...BUG, "body"], columns: ["key", "status", "title"] },
  // `bug reopen`: the new task, with the bug it belongs to.
  bugReopened: { fields: [...TASK, "bug"], columns: TASK_COLUMNS },
  // Interviews as the API lists them, plus `url` and the averages of the scores and of the
  // experience dimensions judged (null when none is). -q prints ids.
  interview: {
    fields: INTERVIEW,
    columns: ["heldAt", "candidateName", "position", "interviewer", "average"],
    quiet: "id",
  },
  // `interview view`, `create` and `edit`: also the notes.
  interviewDetail: {
    fields: [...INTERVIEW, "body"],
    columns: ["heldAt", "candidateName", "position", "average"],
    quiet: "id",
  },
  // `interview export`: where the spreadsheet went and how many interviews it holds.
  interviewExport: { fields: ["path", "count"], quiet: "path" },
  // `interview download`: the resume and where it went.
  interviewResume: {
    fields: ["id", "name", "mimeType", "size", "updatedAt", "path"],
    columns: ["name", "size", "path"],
    quiet: "path",
  },
  // Chat messages as the API returns them, plus `url` (the conversation scrolled to it).
  // Mentions are `<@userId>` in `body`; `mentions` lists the ids and `tasks` the task keys.
  // `attachments` are the files ({id, name, mimeType, size, url}, url absolute) and `pinned`
  // is {at, by} or null.
  chatMessage: {
    fields: CHAT_MESSAGE,
    columns: ["seq", "author", "createdAt", "body"],
    quiet: "id",
  },
  // `chat list`: the caller's conversations with where they are in each; `title` is `#name`
  // for a channel and the other person's name for a direct conversation.
  chatConversation: {
    fields: [
      "id",
      "workspaceId",
      "kind",
      "title",
      "name",
      "description",
      "visibility",
      "otherUser",
      "memberCount",
      "pinCount",
      "createdBy",
      "createdAt",
      "lastMessageAt",
      "lastSeq",
      "lastReadSeq",
      "unread",
      "mentions",
      "lastMessage",
      "url",
    ],
    columns: ["title", "unread", "mentions", "lastMessageAt"],
    quiet: "id",
  },
  // `chat search`: each matching message with the conversation it is in.
  chatSearchHit: {
    fields: [...CHAT_MESSAGE, "conversation"],
    columns: ["conversation", "author", "createdAt", "body"],
    quiet: "id",
  },
  // `chat download`: each file saved and where.
  chatDownload: {
    fields: ["id", "name", "mimeType", "size", "url", "messageId", "path"],
    columns: ["name", "size", "path"],
    quiet: "path",
  },
  // `chat detach`: the file removed, and whether its message went with it (nothing else left).
  chatDetached: { fields: ["id", "name", "messageId", "deleted", "messageDeleted"], quiet: "id" },
  // `chat mark-read`: the conversation and the seq it is now read up to.
  chatRead: { fields: ["id", "title", "lastReadSeq", "url"], quiet: "id" },
  // Channels as the API lists them, with whether the caller is in each.
  channel: {
    fields: CHANNEL,
    columns: ["name", "visibility", "memberCount", "joined", "description"],
    quiet: "name",
  },
  // `channel view` and `channel invite`: also the members, and whether the caller may rename,
  // delete or remove people from it (its creator and workspace owners).
  channelView: {
    fields: [...CHANNEL, "canManage", "members"],
    columns: ["name", "visibility", "memberCount", "joined"],
    quiet: "name",
  },
  // `task search`: the API's short task references, matched by title or key.
  taskRef: { fields: ["id", "key", "title", "status"], columns: ["key", "status", "title"] },
  // `task history`: status changes, oldest first.
  taskHistory: {
    fields: ["id", "fromStatus", "toStatus", "updatedAt", "updatedBy"],
    columns: ["updatedAt", "updatedBy", "fromStatus", "toStatus"],
  },
  // `task url` and `task open`: the task's web link.
  taskLink: { fields: ["id", "key", "url"], quiet: "url" },
} as const satisfies Record<string, FieldSet>

export type OutputName = keyof typeof FIELD_SETS

type Row = Record<string, unknown>

// Detail views (`task view`, `project view`, `status`) are titled sections, like the web's
// panels: a bold title where there is color, then rows without a header.
export const section = (mode: Mode, title: string, body: string) =>
  `${mode.color ? styleText("bold", title) : title}
${body}`
export const rows = (mode: Mode, items: Row[], columns: string[]) =>
  formatTable(items, columns, { tty: mode.tty, width: mode.width, header: false })

const isRow = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v)

// The default table, for a command's own format to fall back on.
export const asTable = (mode: Mode, data: unknown, output?: OutputName) =>
  render(data, { output, json: false, quiet: false, mode })

export function render(
  data: unknown,
  opts: { output?: OutputName; fields?: string[]; json: boolean; quiet: boolean; mode: Mode },
): string {
  if (opts.json) return toJson(project(data, opts.fields))
  const set: FieldSet | undefined = opts.output && FIELD_SETS[opts.output]
  if (opts.quiet) {
    // The identifier people pipe into the next command.
    const idOf = (row: unknown) =>
      isRow(row) ? (set?.quiet ? row[set.quiet] : (row.key ?? row.id)) : undefined
    const ids = (Array.isArray(data) ? data : [data]).map(idOf).filter((id) => id !== undefined)
    return ids.map((id) => `${id}\n`).join("")
  }
  const table = { tty: opts.mode.tty, width: opts.mode.width, color: opts.mode.color }
  if (Array.isArray(data)) {
    const rows = data.filter(isRow)
    const columns = opts.fields ?? [
      ...(set ? (set.columns ?? set.fields) : Object.keys(rows[0] ?? {})),
    ]
    return formatTable(rows, columns, table)
  }
  if (isRow(data)) {
    const keys = opts.fields ?? Object.keys(data)
    const rows = keys.map((field) => ({
      field,
      value: opts.mode.tty ? (timestampText(field, data[field]) ?? data[field]) : data[field],
    }))
    return formatTable(rows, ["field", "value"], { ...table, header: false })
  }
  return data === undefined ? "" : `${String(data)}\n`
}
