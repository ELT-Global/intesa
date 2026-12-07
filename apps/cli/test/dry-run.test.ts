import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { signIn } from "../../api/test/helpers"
import { TOOL_KINDS } from "../src/mcp/tools"
import {
  type RunOptions,
  removeSandboxes,
  startServer,
  type TestServer,
  type World,
  world,
} from "./helpers"

// Every command of `intesa schema` is either a read or a mutation. Each mutation, run with
// --dry-run, prints the one request it would have made first (a file it would have written
// shows as method WRITE) and changes nothing: not the server, not the config.

const READS = [
  "intesa auth status",
  "intesa auth token",
  "intesa workspace list",
  "intesa workspace view",
  "intesa project list",
  "intesa project view",
  "intesa task list",
  "intesa task view",
  "intesa task history",
  "intesa task search",
  "intesa task open",
  "intesa task url",
  "intesa board",
  "intesa member list",
  "intesa tag list",
  "intesa field list",
  "intesa bug list",
  "intesa bug view",
  "intesa interview list",
  "intesa interview view",
  "intesa interview download",
  "intesa chat list",
  "intesa chat view",
  "intesa chat search",
  "intesa chat watch",
  "intesa chat pins",
  "intesa chat download",
  "intesa channel list",
  "intesa channel view",
  "intesa artifact list",
  "intesa artifact download",
  "intesa artifact view",
  "intesa status",
  "intesa week",
  "intesa config get",
  "intesa config list",
  "intesa schema",
  "intesa token list",
  "intesa me view",
  "intesa github view",
  "intesa completion",
  "intesa mcp",
]

type Expected = {
  args: string[]
  method: string
  // Exact for requests; for WRITE, the end of the file's path.
  path: string
  body?: Record<string, unknown>
  env?: RunOptions["env"]
}

let server: TestServer
let w: World
let mutations: Record<string, Expected>

beforeAll(async () => {
  server = await startServer()
  w = await world(server)
  const { workspace, project, me, session, box } = w
  const mei = await w.addPerson("Mei Member")
  const members = (await session.call("GET", `/api/workspaces/${workspace.id}/members`)).body
    .members as { id: string; userId: string }[]
  const memberId = (userId: string) => members.find((m) => m.userId === userId)?.id
  const tag = await w.addTag("bug")
  const field = await w.addField({ name: "Estimate", type: "number" })
  const parent = await w.addTask({ title: "Parent" })
  await w.addTask({ title: "Kid", parentTaskId: parent.id })
  const other = await w.addTask({ title: "Other" })
  // A resolved bug, so reopening it is possible.
  const bugTask = await w.addTask({ title: "Crash", tagIds: [tag.id] })
  await w.patchTask(bugTask.id, { status: "complete", reviewedById: null, testedById: null })
  const bug = (await w.getTask(bugTask.id)).bug as { id: string; key: string }
  await session.call("POST", `/api/tasks/${parent.id}/relationships`, {
    type: "blocks",
    taskId: other.id,
  })

  const notes = join(box.root, "files", "notes.md")
  mkdirSync(join(box.root, "files"), { recursive: true })
  writeFileSync(notes, "# Notes\n")
  const form = new FormData()
  form.append("file", new File(["# Old\n"], "notes.md"))
  const upload = await session.request(`/api/tasks/${parent.id}/artifacts`, {
    method: "POST",
    body: form,
  })
  const { artifact } = (await upload.json()) as { artifact: { id: string } }
  const editor = join(box.root, "editor.ts")
  writeFileSync(
    editor,
    `import { appendFileSync } from "node:fs"\nappendFileSync(process.argv[2], "edited\\n")`,
  )

  // An interview with a resume, to edit, download and delete.
  const recorded = await session.call("POST", `/api/workspaces/${workspace.id}/interviews`, {
    candidateName: "Ada Lovelace",
    candidateEmail: "ada@example.com",
    position: "Backend Engineer",
    interviewerId: me,
    heldAt: "2026-12-01T10:00:00Z",
    durationMinutes: 60,
    scores: { theory: 3, practical: 3, communication: 3 },
  })
  const interview = recorded.body.interview as { id: string }
  const cv = join(box.root, "files", "cv.pdf")
  writeFileSync(cv, "%PDF-1.4\n%%EOF\n")

  // Chat: #general with Mei and a message of the user's; #lobby, which the user is not in;
  // and Una, who is in no channel.
  const una = await w.addPerson("Una Outsider")
  const general = (
    await session.call("POST", `/api/workspaces/${workspace.id}/chat/channels`, {
      name: "general",
      visibility: "public",
      memberIds: [mei.id],
    })
  ).body.channel as { id: string }
  const said = (
    await session.call("POST", `/api/chat/channels/${general.id}/messages`, { body: "hello" })
  ).body.message as { id: string }
  // A message with a file, to remove it from.
  const chatFile = new FormData()
  chatFile.append("file", new File(["log line\n"], "build.log"))
  const uploaded = (await (
    await session.request(`/api/chat/channels/${general.id}/attachments`, {
      method: "POST",
      body: chatFile,
    })
  ).json()) as { attachment: { id: string } }
  const withFile = (
    await session.call("POST", `/api/chat/channels/${general.id}/messages`, {
      body: "the log",
      attachmentIds: [uploaded.attachment.id],
    })
  ).body.message as { id: string }
  const meiSession = await signIn(server.app, mei.email)
  const lobby = (
    await meiSession.call("POST", `/api/workspaces/${workspace.id}/chat/channels`, {
      name: "lobby",
      visibility: "public",
    })
  ).body.channel as { id: string }
  const channel = `/api/chat/channels/${general.id}`

  const task = `/api/tasks/${parent.id}`
  const members_ = `/api/workspaces/${workspace.id}/members`
  mutations = {
    "intesa auth login": {
      args: ["auth", "login", "--dev", "--email", "dry-login@example.com"],
      method: "POST",
      path: "/api/auth/dev-login",
      body: { email: "dry-login@example.com" },
    },
    "intesa auth logout": {
      args: ["auth", "logout"],
      method: "DELETE",
      path: "/api/me/tokens/current",
    },
    "intesa workspace create": {
      args: ["ws", "create", "Dry", "--slug", `dry-${w.id}`],
      method: "POST",
      path: "/api/workspaces",
      body: { name: "Dry", slug: `dry-${w.id}` },
    },
    "intesa workspace rename": {
      args: ["ws", "rename", "Renamed"],
      method: "PATCH",
      path: `/api/workspaces/${workspace.id}`,
      body: { name: "Renamed" },
    },
    "intesa workspace use": {
      args: ["ws", "use", workspace.slug],
      method: "WRITE",
      path: "config.json",
      body: { workspace: workspace.slug },
    },
    "intesa project create": {
      args: ["p", "create", "Dry", "--key", "dry"],
      method: "POST",
      path: `/api/workspaces/${workspace.id}/projects`,
      body: { name: "Dry", key: "DRY" },
    },
    "intesa project edit": {
      args: ["p", "edit", "WEB", "--no-description"],
      method: "PATCH",
      path: `/api/projects/${project.id}`,
      body: { description: null },
    },
    "intesa project delete": {
      args: ["p", "delete", "WEB"],
      method: "DELETE",
      path: `/api/projects/${project.id}`,
    },
    "intesa project use": {
      args: ["p", "use", "web", "--local"],
      method: "WRITE",
      path: ".intesa.json",
      body: { project: "WEB" },
    },
    "intesa task create": {
      args: ["task", "create", "-p", "WEB", "-T", "Dry", "-a", "@me", "--field", "Estimate=3"],
      method: "POST",
      path: `/api/projects/${project.id}/tasks`,
      body: { title: "Dry", assigneeIds: [me], customFields: { [field.id]: 3 } },
    },
    "intesa task edit": {
      args: ["task", "edit", parent.key, "--add-assignee", "Mei Member", "--no-due"],
      method: "PATCH",
      path: task,
      body: { dueAt: null, assigneeIds: [mei.id] },
    },
    // Only the parent's request: its subtasks would follow it.
    "intesa task move": {
      args: ["task", "move", parent.key, "complete", "--subtasks", "match", "--top"],
      method: "PATCH",
      path: task,
      body: { status: "complete", placement: "first" },
    },
    "intesa task start": {
      args: ["task", "start", parent.key],
      method: "PATCH",
      path: task,
      body: { status: "in_progress" },
    },
    "intesa task review": {
      args: ["task", "review", parent.key],
      method: "PATCH",
      path: task,
      body: { status: "review" },
    },
    "intesa task done": {
      args: ["task", "done", parent.key],
      method: "PATCH",
      path: task,
      body: { status: "complete" },
    },
    "intesa task assign": {
      args: ["task", "assign", parent.key],
      method: "PATCH",
      path: task,
      body: { assigneeIds: [me] },
    },
    "intesa task unassign": {
      args: ["task", "unassign", parent.key, "mei member"],
      method: "PATCH",
      path: task,
      body: { assigneeIds: [] },
    },
    "intesa task delete": { args: ["task", "delete", parent.key], method: "DELETE", path: task },
    "intesa task link": {
      args: ["task", "link", parent.key, "--related", other.key],
      method: "POST",
      path: `${task}/relationships`,
      body: { type: "related", taskId: other.id },
    },
    // Unlinked from the other side: the link is found, then removed.
    "intesa task unlink": {
      args: ["task", "unlink", other.key, parent.key],
      method: "DELETE",
      path: `/api/tasks/${other.id}/relationships/${parent.id}?type=blocked_by`,
    },
    "intesa member add": {
      args: ["member", "add", "new@example.com", "--role", "owner"],
      method: "POST",
      path: members_,
      body: { email: "new@example.com", role: "owner" },
    },
    "intesa member role": {
      args: ["member", "role", mei.email, "owner"],
      method: "PATCH",
      path: `${members_}/${memberId(mei.id)}`,
      body: { role: "owner" },
    },
    "intesa member remove": {
      args: ["member", "remove", "Mei Member"],
      method: "DELETE",
      path: `${members_}/${memberId(mei.id)}`,
    },
    "intesa member leave": {
      args: ["member", "leave"],
      method: "DELETE",
      path: `${members_}/${memberId(me)}`,
    },
    "intesa tag create": {
      args: ["tag", "create", "Plain"],
      method: "POST",
      path: `/api/workspaces/${workspace.id}/tags`,
      body: { name: "Plain" },
    },
    "intesa tag edit": {
      args: ["tag", "edit", "BUG", "--color", "gray"],
      method: "PATCH",
      path: `/api/tags/${tag.id}`,
      body: { color: "gray" },
    },
    "intesa tag delete": {
      args: ["tag", "delete", "bug"],
      method: "DELETE",
      path: `/api/tags/${tag.id}`,
    },
    "intesa field create": {
      args: [
        "field",
        "create",
        "Stage",
        "-p",
        "WEB",
        "--type",
        "select",
        "--option",
        "A",
        "--required",
      ],
      method: "POST",
      path: `/api/projects/${project.id}/custom-fields`,
      body: { name: "Stage", type: "select", required: true, options: ["A"] },
    },
    "intesa field edit": {
      args: ["field", "edit", "estimate", "-p", "WEB", "--name", "Points"],
      method: "PATCH",
      path: `/api/custom-fields/${field.id}`,
      body: { name: "Points" },
    },
    "intesa field delete": {
      args: ["field", "delete", "Estimate", "-p", "WEB"],
      method: "DELETE",
      path: `/api/custom-fields/${field.id}`,
    },
    "intesa artifact upload": {
      args: ["artifact", "upload", parent.key, notes],
      method: "POST",
      path: `${task}/artifacts`,
      body: { file: { name: "notes.md", size: 8 } },
    },
    "intesa artifact edit": {
      args: ["artifact", "edit", parent.key, "notes.md"],
      method: "PUT",
      path: `${task}/artifacts/${artifact.id}`,
      env: { INTESA_EDITOR: `"${process.execPath}" "${editor}"` },
    },
    "intesa artifact replace": {
      args: ["artifact", "replace", parent.key, "notes.md", notes],
      method: "PUT",
      path: `${task}/artifacts/${artifact.id}`,
    },
    "intesa artifact delete": {
      args: ["artifact", "delete", parent.key, "notes.md"],
      method: "DELETE",
      path: `${task}/artifacts/${artifact.id}`,
    },
    "intesa interview create": {
      args: [
        "interview",
        "create",
        "-n",
        "Grace Hopper",
        "-e",
        "grace@example.com",
        "--position",
        "SRE",
        "--at",
        "2026-12-02T09:00:00Z",
        "-d",
        "45",
        "--theory",
        "2",
        "--practical",
        "fair",
        "--communication",
        "4",
        "-r",
        cv,
      ],
      method: "POST",
      path: `/api/workspaces/${workspace.id}/interviews`,
      body: {
        candidateName: "Grace Hopper",
        scores: { theory: 2, practical: 2, communication: 4 },
      },
    },
    "intesa interview edit": {
      args: ["interview", "edit", "ada@example.com", "--depth", "4", "--no-job-url"],
      method: "PATCH",
      path: `/api/interviews/${interview.id}`,
      body: { experience: { depth: 4 }, jobDescriptionUrl: null },
    },
    "intesa interview export": {
      args: ["interview", "export", "-o", join(box.root, "files", "out.csv")],
      method: "WRITE",
      path: "out.csv",
      body: { interviews: 1 },
    },
    "intesa interview delete": {
      args: ["interview", "delete", interview.id],
      method: "DELETE",
      path: `/api/interviews/${interview.id}`,
    },
    "intesa chat send": {
      args: ["chat", "send", "general", `hi <@${mei.email}>`],
      method: "POST",
      path: `${channel}/messages`,
      body: { body: `hi <@${mei.id}>` },
    },
    "intesa chat edit": {
      args: ["chat", "edit", said.id, "-b", "hello again"],
      method: "PATCH",
      path: `/api/chat/messages/${said.id}`,
      body: { body: "hello again" },
    },
    "intesa chat delete": {
      args: ["chat", "delete", said.id],
      method: "DELETE",
      path: `/api/chat/messages/${said.id}`,
    },
    "intesa chat pin": {
      args: ["chat", "pin", said.id],
      method: "PUT",
      path: `/api/chat/messages/${said.id}/pin`,
    },
    "intesa chat unpin": {
      args: ["chat", "unpin", said.id],
      method: "DELETE",
      path: `/api/chat/messages/${said.id}/pin`,
    },
    "intesa chat detach": {
      args: ["chat", "detach", withFile.id, "build.log"],
      method: "DELETE",
      path: `/api/chat/attachments/${uploaded.attachment.id}`,
    },
    "intesa chat mark-read": {
      args: ["chat", "mark-read", "general"],
      method: "POST",
      path: `${channel}/read`,
      body: { seq: 2 },
    },
    "intesa channel create": {
      args: ["channel", "create", "Design Review", "--private", "-m", una.email],
      method: "POST",
      path: `/api/workspaces/${workspace.id}/chat/channels`,
      body: { name: "design-review", visibility: "private", memberIds: [una.id] },
    },
    "intesa channel edit": {
      args: ["channel", "edit", "general", "--name", "all-hands", "--no-description"],
      method: "PATCH",
      path: channel,
      body: { name: "all-hands", description: null },
    },
    "intesa channel delete": {
      args: ["channel", "delete", "general"],
      method: "DELETE",
      path: channel,
    },
    "intesa channel join": {
      args: ["channel", "join", "lobby"],
      method: "POST",
      path: `/api/chat/channels/${lobby.id}/join`,
    },
    "intesa channel leave": {
      args: ["channel", "leave", "general"],
      method: "POST",
      path: `${channel}/leave`,
    },
    "intesa channel invite": {
      args: ["channel", "invite", "general", una.email],
      method: "POST",
      path: `${channel}/members`,
      body: { userIds: [una.id] },
    },
    "intesa channel remove": {
      args: ["channel", "remove", "general", mei.email],
      method: "DELETE",
      path: `${channel}/members/${mei.id}`,
    },
    "intesa bug edit": {
      args: ["bug", "edit", bug.key, "-T", "Renamed"],
      method: "PATCH",
      path: `/api/bugs/${bug.id}`,
      body: { title: "Renamed" },
    },
    "intesa bug reopen": {
      args: ["bug", "reopen", bug.key, "-T", "Again"],
      method: "POST",
      path: `/api/bugs/${bug.id}/tasks`,
      body: { title: "Again" },
    },
    "intesa api": {
      args: ["api", "/auth/dev-login", "-f", "email=api-dry@example.com"],
      method: "POST",
      path: "/api/auth/dev-login",
      body: { email: "api-dry@example.com" },
    },
    "intesa config set": {
      args: ["config", "set", "editor", "vim -f"],
      method: "WRITE",
      path: "config.json",
      body: { editor: "vim -f" },
    },
    "intesa token create": {
      args: ["token", "create", "--name", "dry", "--scope", "read", "--expires", "90d"],
      method: "POST",
      path: "/api/me/tokens",
      body: { name: "dry", scope: "read", expiresInDays: 90 },
    },
    "intesa token revoke": {
      args: ["token", "revoke", w.tokenId],
      method: "DELETE",
      path: `/api/me/tokens/${w.tokenId}`,
    },
    "intesa me edit": {
      args: ["me", "edit", "--name", "Dry Run"],
      method: "PATCH",
      path: "/api/me",
      body: { name: "Dry Run" },
    },
    "intesa me 2fa": {
      args: ["me", "2fa", "disable", "--code", "123456"],
      method: "POST",
      path: "/api/me/2fa/disable",
      body: { code: "123456" },
    },
    "intesa github create": {
      args: ["github", "create"],
      method: "POST",
      path: `/api/workspaces/${workspace.id}/github`,
    },
    "intesa github edit": {
      args: ["github", "edit", "--merge-branch", "main"],
      method: "PATCH",
      path: `/api/workspaces/${workspace.id}/github`,
      body: { mergeBranch: "main" },
    },
    "intesa github token": {
      args: ["github", "token", "--clear"],
      method: "PATCH",
      path: `/api/workspaces/${workspace.id}/github`,
      body: { token: null },
    },
    "intesa github delete": {
      args: ["github", "delete"],
      method: "DELETE",
      path: `/api/workspaces/${workspace.id}/github`,
    },
  }
})
afterAll(() => {
  server.stop()
  removeSandboxes()
})

const TABLES = [
  "users",
  "workspaces",
  "workspaceMembers",
  "projects",
  "tasks",
  "taskAssignees",
  "tags",
  "taskTags",
  "taskStatusHistory",
  "taskRelationships",
  "customFieldDefinitions",
  "taskCustomFieldValues",
  "artifacts",
  "bugs",
  "bugTasks",
  "bugImages",
  "interviews",
  "interviewResumes",
  "chatChannels",
  "chatMembers",
  "chatMessages",
  "chatMentions",
  "chatAttachments",
  "apiTokens",
  "sessions",
  "githubWebhooks",
  "taskPullRequests",
] as const

// Everything a mutation could change. Reads touch a token's lastUsedAt and the cached
// workspace in hosts.json, which are bookkeeping rather than changes.
async function state() {
  const db: Record<string, unknown> = {}
  for (const table of TABLES) {
    const rows = (await server.db
      .selectFrom(table as "users")
      .selectAll()
      .execute()) as Record<string, unknown>[]
    db[table] = rows.map(({ lastUsedAt: _, ...row }) => row)
  }
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null)
  const hosts = JSON.parse(read(join(w.box.configDir, "hosts.json")) ?? "{}")
  for (const entry of Object.values(hosts)) delete (entry as { workspace?: unknown }).workspace
  return {
    db,
    hosts,
    config: read(join(w.box.configDir, "config.json")),
    local: read(join(w.box.root, "work", ".intesa.json")),
  }
}

describe("--dry-run", () => {
  test("every command is a read or a mutation", async () => {
    const schema = (await w.box.run(["schema"])).json()
    const commands: string[] = schema.commands.map((c: { command: string }) => c.command)
    const mutating = Object.keys(mutations)
    expect(commands.filter((c) => !READS.includes(c) && !mutating.includes(c))).toEqual([])
    expect(mutating.filter((c) => !commands.includes(c))).toEqual([])
  })

  // `intesa mcp` tells agents its read tools change nothing.
  test("every read-only MCP tool is a read", () => {
    const mcpReads = Object.entries(TOOL_KINDS)
      .filter(([, kind]) => kind === "read")
      .map(([command]) => `intesa ${command}`)
    expect(mcpReads.filter((c) => !READS.includes(c))).toEqual([])
  })

  // test.each needs its table before the world exists, so the names are listed here.
  const names = [
    "intesa auth login",
    "intesa auth logout",
    "intesa workspace create",
    "intesa workspace rename",
    "intesa workspace use",
    "intesa project create",
    "intesa project edit",
    "intesa project delete",
    "intesa project use",
    "intesa task create",
    "intesa task edit",
    "intesa task move",
    "intesa task start",
    "intesa task review",
    "intesa task done",
    "intesa task assign",
    "intesa task unassign",
    "intesa task delete",
    "intesa task link",
    "intesa task unlink",
    "intesa member add",
    "intesa member role",
    "intesa member remove",
    "intesa member leave",
    "intesa tag create",
    "intesa tag edit",
    "intesa tag delete",
    "intesa field create",
    "intesa field edit",
    "intesa field delete",
    "intesa artifact upload",
    "intesa artifact edit",
    "intesa artifact replace",
    "intesa artifact delete",
    "intesa bug edit",
    "intesa bug reopen",
    "intesa interview create",
    "intesa interview edit",
    "intesa interview export",
    "intesa interview delete",
    "intesa chat send",
    "intesa chat edit",
    "intesa chat delete",
    "intesa chat mark-read",
    "intesa chat pin",
    "intesa chat unpin",
    "intesa chat detach",
    "intesa channel create",
    "intesa channel edit",
    "intesa channel delete",
    "intesa channel join",
    "intesa channel leave",
    "intesa channel invite",
    "intesa channel remove",
    "intesa api",
    "intesa config set",
    "intesa token create",
    "intesa token revoke",
    "intesa me edit",
    "intesa me 2fa",
    "intesa github create",
    "intesa github edit",
    "intesa github token",
    "intesa github delete",
  ]

  test("lists every mutation", () => {
    expect([...names].sort()).toEqual(Object.keys(mutations).sort())
  })

  test.each(names)("%s prints one request and changes nothing", async (name) => {
    const expected = mutations[name]
    if (!expected) throw new Error(`no dry run for ${name}`)
    const before = await state()
    const r = await w.box.run([...expected.args, "--dry-run"], { env: expected.env })
    expect(r.exitCode, r.stderr).toBe(0)
    const printed = r.json()
    expect(Object.keys(printed).sort()).toEqual(["body", "method", "path"])
    expect(printed.method).toBe(expected.method)
    if (expected.method === "WRITE") expect(printed.path).toEndWith(expected.path)
    else expect(printed.path).toBe(expected.path)
    if (expected.body !== undefined) expect(printed.body).toMatchObject(expected.body)
    expect(await state()).toEqual(before)
  })
})
