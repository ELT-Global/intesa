import { PRIORITIES, SIZES, STATUSES } from "@intesa/api/schemas"
import { z } from "zod"
import {
  customFieldAssignments,
  customFieldNames,
  people,
  tagNames,
  taskKeys,
} from "../../client/candidates"
import { webLinks } from "../../client/links"
import { resolver } from "../../client/resolve"
import { isInteractive } from "../../io/prompt"
import { usageError } from "../../output/errors"
import { defineCommand } from "../../registry/define"
import {
  customFields,
  dueDate,
  linkedPullRequest,
  prFlag,
  readBody,
  showTasks,
  signoffFlags,
  signoffId,
  splitList,
  tagIds,
  taskArg,
  userIds,
} from "./shared"

const textFlags = {
  title: z.string().optional().meta({ short: "T", placeholder: "title", description: "Title" }),
  body: z
    .string()
    .optional()
    .meta({ short: "b", placeholder: "text", description: "Description (markdown)" }),
  bodyFile: z.string().optional().meta({
    short: "F",
    placeholder: "file",
    description: "Read the description from a file (- for stdin)",
  }),
}

const createTags = z
  .boolean()
  .default(false)
  .meta({ description: "Create tags that do not exist yet" })

const fieldFlag = z.array(z.string()).default([]).meta({
  placeholder: "NAME=VALUE",
  description: "Set a custom field; values are checked against the field's type",
  complete: customFieldAssignments,
})

export const create = defineCommand({
  name: "create",
  aliases: ["new"],
  summary: "Create a task",
  description:
    "Create a task in the current project, or a subtask with --parent. On a terminal,\n" +
    "without -T a form asks for the title and whatever else was not given as a flag:\n" +
    "status, priority, size, people, tags, due date and the description. Otherwise -T is\n" +
    "required.\n\n" +
    "People are emails, names or @me; tags are names. Unknown tags are an error unless\n" +
    "--create-tags is given. Custom field values are checked locally: numbers, true/false,\n" +
    "YYYY-MM-DD dates and the options of a select field.\n\n" +
    "A top-level task cannot be created as complete until --reviewed-by and --tested-by say who\n" +
    "reviewed and tested it (a person, or none for nobody).",
  flags: z.object({
    ...textFlags,
    status: z
      .enum(STATUSES)
      .optional()
      .meta({ short: "s", placeholder: "status", description: "Status (default todo)" }),
    priority: z
      .enum(PRIORITIES)
      .optional()
      .meta({ placeholder: "priority", description: "Priority" }),
    size: z
      .enum(SIZES)
      .optional()
      .meta({ placeholder: "size", description: "T-shirt size: xs, s, m, l or xl" }),
    due: z.string().optional().meta({ placeholder: "YYYY-MM-DD", description: "Due date" }),
    assignee: z.array(z.string()).default([]).meta({
      short: "a",
      placeholder: "person",
      description: "Assign people: @me, an email or a name",
      complete: people,
    }),
    tag: z
      .array(z.string())
      .default([])
      .meta({ short: "t", placeholder: "tag", description: "Add tags", complete: tagNames }),
    createTags,
    parent: z.string().optional().meta({
      placeholder: "TASK",
      description: "Create a subtask of this task, in its project",
      complete: taskKeys,
    }),
    ...signoffFlags,
    field: fieldFlag,
  }),
  context: ["workspace", "project"],
  output: "task",
  examples: [
    'intesa task create -T "Fix login redirect" -a @me -t auth --priority high --size m',
    'intesa task create --parent WEB-12 -T "Write tests"',
    "intesa task create -p WEB -T Notes -F notes.md --field Estimate=3",
    'intesa task create -T "Hotfix" -s complete --reviewed-by @me --tested-by none',
  ],
  async run(ctx, _args, flags) {
    // Without a title a person fills in the rest too, in a form like the web's dialog.
    if (flags.title === undefined && !isInteractive(ctx)) {
      throw usageError("missing --title (required when not interactive)")
    }
    // The flags are checked first, so a typo in one does not throw away a filled-in form.
    dueDate(flags.due)
    const given = await readBody(ctx, flags)
    const r = resolver(ctx)
    const parent = flags.parent === undefined ? undefined : await r.task(flags.parent)
    // A subtask lives in its parent's project unless -p says otherwise (the server then
    // rejects the mismatch).
    const project = parent && !ctx.globals.project ? parent.project : await r.project()
    const projectId = project.id
    const values = await customFields(ctx, projectId, flags.field)
    const people = await userIds(ctx, splitList(flags.assignee))
    const reviewedById = await signoffId(ctx, flags.reviewedBy)
    const testedById = await signoffId(ctx, flags.testedBy)

    const form =
      flags.title === undefined ? await (await import("./form")).createForm(ctx, flags) : undefined
    const title = flags.title ?? form?.title ?? ""
    const body = form?.body ?? given
    const dueAt = dueDate(flags.due ?? form?.due)
    const assigneeIds = [...people, ...(await userIds(ctx, form?.assignees ?? []))]
    // Tags named in the form were picked or typed as new ones, so they are created.
    const tags = await tagIds(
      ctx,
      [...splitList(flags.tag), ...(form?.tags ?? [])],
      flags.createTags || (form?.tags.length ?? 0) > 0,
    )

    const { client } = await ctx.http()
    const res = await client.api.projects[":projectId"].tasks.$post({
      param: { projectId },
      json: {
        title,
        status: flags.status ?? form?.status,
        priority: flags.priority ?? form?.priority,
        size: flags.size ?? form?.size,
        dueAt,
        body,
        parentTaskId: parent?.id,
        reviewedById,
        testedById,
        ...(assigneeIds.length > 0 && { assigneeIds }),
        ...(tags.length > 0 && { tagIds: tags }),
        ...(Object.keys(values).length > 0 && { customFields: values }),
      },
    })
    return (await webLinks(ctx, project.workspaceId)).task((await res.json()).task)
  },
  human: showTasks,
})

export const edit = defineCommand({
  name: "edit",
  summary: "Change a task's title, description, priority, size, due date, people, tags or fields",
  description:
    "Change a task with one request. Assignees and tags are added and removed one by one;\n" +
    "the rest of the task is left as it is. Use `task move` to change the status.\n" +
    "--reviewed-by and --tested-by record who reviewed and who tested it (a person, or none\n" +
    "for nobody), at any status. --pr links a pull request and --remove-pr unlinks one,\n" +
    "which never changes the status. --released marks the task's merged pull requests as in\n" +
    "the production branch, for code the webhook could not follow there (squashed or\n" +
    "reworded commits); it records who did, and cannot be undone.\n\n" +
    "Without flags the task opens in your editor as a document: its properties between\n" +
    "--- lines, then the description.\n\n" +
    "  ---\n" +
    "  title: Fix login redirect\n" +
    "  status: in_progress\n" +
    "  priority: high\n" +
    "  size: m\n" +
    "  due: 2026-10-15\n" +
    "  assignees: [Mei Chen, @me]\n" +
    "  tags: [auth, bug]\n" +
    "  reviewedBy: Mei Chen\n" +
    "  testedBy: none\n" +
    "  fields: { Estimate: 3 }\n" +
    "  ---\n" +
    "  The description, in Markdown.\n\n" +
    "What changed is saved with one request; a status change then treats subtasks as\n" +
    "`task move` does. An empty value clears, except that reviewedBy and testedBy stay empty\n" +
    "until answered (none means nobody). Without a terminal this needs INTESA_EDITOR, a\n" +
    "command that edits the file it is given and exits.",
  args: [taskArg],
  flags: z.object({
    ...textFlags,
    priority: z
      .enum(PRIORITIES)
      .nullable()
      .optional()
      .meta({ placeholder: "priority", description: "Priority; --no-priority clears it" }),
    size: z.enum(SIZES).nullable().optional().meta({
      placeholder: "size",
      description: "T-shirt size (xs, s, m, l, xl); --no-size clears it",
    }),
    due: z
      .string()
      .nullable()
      .optional()
      .meta({ placeholder: "YYYY-MM-DD", description: "Due date; --no-due clears it" }),
    addAssignee: z
      .array(z.string())
      .default([])
      .meta({ placeholder: "person", description: "Assign someone", complete: people }),
    removeAssignee: z
      .array(z.string())
      .default([])
      .meta({ placeholder: "person", description: "Unassign someone", complete: people }),
    addTag: z
      .array(z.string())
      .default([])
      .meta({ placeholder: "tag", description: "Add a tag", complete: tagNames }),
    removeTag: z
      .array(z.string())
      .default([])
      .meta({ placeholder: "tag", description: "Remove a tag", complete: tagNames }),
    createTags,
    ...signoffFlags,
    pr: prFlag,
    removePr: z.string().optional().meta({
      placeholder: "PR",
      description: "Unlink a pull request: its link, owner/repo#number or number",
    }),
    released: z.boolean().default(false).meta({
      description:
        "Mark the task's merged pull requests as in the production branch (main) by hand; cannot be undone",
    }),
    field: fieldFlag,
    clearField: z.array(z.string()).default([]).meta({
      placeholder: "NAME",
      description: "Clear a custom field",
      complete: customFieldNames,
    }),
  }),
  context: ["workspace", "project"],
  output: "task",
  examples: [
    'intesa task edit WEB-12 -T "Fix the login redirect" --priority urgent',
    "intesa task edit WEB-12 --add-assignee @me --remove-tag blocked --no-due",
    "intesa task edit WEB-12 --size xl",
    "intesa task edit WEB-12 --field Estimate=5 --clear-field Stage",
    "intesa task edit WEB-12 --reviewed-by mei@example.com --tested-by none",
    "intesa task edit WEB-12 --released",
    "intesa task edit WEB-12 --pr acme/web#482 --remove-pr 480",
    "intesa task edit WEB-12",
  ],
  async run(ctx, { task: ref }, flags) {
    const people = flags.addAssignee.length > 0 || flags.removeAssignee.length > 0
    const labels = flags.addTag.length > 0 || flags.removeTag.length > 0
    const nothing =
      [
        flags.title,
        flags.body,
        flags.bodyFile,
        flags.priority,
        flags.size,
        flags.due,
        flags.reviewedBy,
        flags.testedBy,
        flags.pr,
        flags.removePr,
      ].every((v) => v === undefined) &&
      !flags.released &&
      !people &&
      !labels &&
      flags.field.length === 0 &&
      flags.clearField.length === 0
    // Without flags the task opens in the editor, for a person or with INTESA_EDITOR set.
    if (nothing) return (await import("./doc")).editTaskDoc(ctx, ref)
    const body = await readBody(ctx, flags)
    const dueAt = dueDate(flags.due)
    const task = await resolver(ctx).task(ref)
    const values = await customFields(ctx, task.projectId, flags.field, flags.clearField)
    const reviewedById = await signoffId(ctx, flags.reviewedBy)
    const testedById = await signoffId(ctx, flags.testedBy)

    // The API replaces whole sets, so the new set is worked out from the current one.
    const nextSet = (current: string[], add: string[], remove: string[]) => {
      const gone = new Set(remove)
      return [...new Set([...current, ...add])].filter((id) => !gone.has(id))
    }
    const assigneeIds = people
      ? nextSet(
          task.assignees.map((a) => a.id),
          await userIds(ctx, splitList(flags.addAssignee)),
          await userIds(ctx, splitList(flags.removeAssignee)),
        )
      : undefined
    const nextTags = labels
      ? nextSet(
          task.tags.map((g) => g.id),
          await tagIds(ctx, splitList(flags.addTag), flags.createTags),
          await tagIds(ctx, splitList(flags.removeTag)),
        )
      : undefined

    const unlinkPullRequestId =
      flags.removePr === undefined ? undefined : linkedPullRequest(task, flags.removePr).id

    const { client } = await ctx.http()
    // One request, so a refused change unlinks nothing either.
    const res = await client.api.tasks[":taskId"].$patch({
      param: { taskId: task.id },
      json: {
        pullRequest: flags.pr,
        unlinkPullRequestId,
        ...(flags.released && { released: true as const }),
        title: flags.title,
        body,
        priority: flags.priority,
        size: flags.size,
        dueAt,
        assigneeIds,
        tagIds: nextTags,
        reviewedById,
        testedById,
        ...(Object.keys(values).length > 0 && { customFields: values }),
      },
    })
    return (await webLinks(ctx, task.project.workspaceId)).task((await res.json()).task)
  },
  human: showTasks,
})
