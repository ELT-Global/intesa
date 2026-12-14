import { type Selectable, sql, type Updateable } from "kysely"
import { deleteDroppedImages } from "../artifacts/images"
import { type BugRef, loadTaskBug, syncTaskBug } from "../bugs/links"
import { type Db, inTransaction, newId, now } from "../db"
import type { TaskTable } from "../db/schema"
import { ApiError } from "../lib/errors"
import type { ProjectRow } from "../projects/service"
import { type PullRequestState, SIGNOFF_REQUIRED, TASK_KEY_PATTERN } from "../schemas"
import type { Role } from "../workspaces/membership"
import { applyCustomFields, loadCustomFieldValues } from "./custom-fields"
import { byBoardOrder, positionFor } from "./order"
import { loadBlockers, loadRelationships } from "./relationships"
import type { CreateTaskInput, PatchTaskInput, Priority, Size, Status } from "./schemas"

export type TaskRow = Selectable<TaskTable>

export type UserRef = { id: string; name: string; avatarUrl: string | null }
export type TagRef = { id: string; name: string; color: string }
export type TaskRef = { id: string; key: string; title: string; status: Status }

/** A pull request linked to a task. The details are null until GitHub has told us about it. */
export type PullRequestRef = {
  id: string
  repo: string
  number: number
  url: string
  title: string | null
  author: string | null
  state: PullRequestState | null
  baseBranch: string | null
  /** The production branch (main) once the PR's commits have been found in it, or marked so. */
  releasedTo: string | null
  /** Who marked it as in the production branch by hand; null when the webhook found it there. */
  releasedBy: UserRef | null
  /** "auto" when a keyword in the PR ("Fixes ELT-151") linked it. */
  source: "manual" | "auto"
  linkedBy: UserRef | null
}

export type TaskSummary = {
  id: string
  projectId: string
  number: number
  key: string
  title: string
  /** The markdown description. */
  body: string | null
  status: Status
  priority: Priority | null
  /** T-shirt size; null while unsized. */
  size: Size | null
  dueAt: string | null
  parentTaskId: string | null
  assignees: UserRef[]
  tags: TagRef[]
  subtaskCount: number
  subtaskDoneCount: number
  pullRequests: PullRequestRef[]
  /** Tasks that block this one, for the hourglass on cards. */
  blockedBy: TaskRef[]
  /** Tasks this one blocks. */
  blocks: TaskRef[]
  /** Who reviewed it: a member, null for nobody; absent while unanswered. */
  reviewedBy?: UserRef | null
  /** Who tested it: a member, null for nobody; absent while unanswered. */
  testedBy?: UserRef | null
  createdAt: string
  updatedAt: string
}

export type TaskDetail = TaskSummary & {
  project: { id: string; name: string; key: string; workspaceId: string }
  parent: TaskRef | null
  subtasks: TaskSummary[]
  related: TaskRef[]
  customFields: Record<string, unknown>
  /** Who created the task; always set. */
  createdBy: UserRef
  /** The bug the task worked on, when it is tagged `bug`. */
  bug: BugRef | null
}

export type HistoryEntry = {
  id: string
  fromStatus: Status | null
  toStatus: Status
  updatedAt: string
  updatedBy: UserRef
}

const groupBy = <T, K>(items: T[], key: (item: T) => K): Map<K, T[]> => {
  const map = new Map<K, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = map.get(k)
    if (list) list.push(item)
    else map.set(k, [item])
  }
  return map
}

// Which tasks to summarise. Related data is fetched with a subquery on the same filter, so
// the number of bound parameters stays constant however many tasks match.
export type TaskScope =
  | { ids: string[] }
  | { projectId: string; topLevel?: boolean }
  | { workspaceId: string; assigneeId: string; excludeComplete?: boolean; limit?: number }
  | { workspaceId: string; dueThrough: string; limit: number }

const scopedIds = (db: Db, scope: TaskScope) => {
  const q = db.selectFrom("tasks").select("tasks.id")
  if ("ids" in scope) return q.where("tasks.id", "in", scope.ids)
  if ("projectId" in scope) {
    const inProject = q.where("tasks.projectId", "=", scope.projectId)
    return scope.topLevel ? inProject.where("tasks.parentTaskId", "is", null) : inProject
  }
  if ("assigneeId" in scope) {
    const mine = q
      .innerJoin("taskAssignees", "taskAssignees.taskId", "tasks.id")
      .where("tasks.workspaceId", "=", scope.workspaceId)
      .where("taskAssignees.userId", "=", scope.assigneeId)
      .orderBy("tasks.updatedAt", "desc")
      .orderBy("tasks.id")
    const open = scope.excludeComplete ? mine.where("tasks.status", "!=", "complete") : mine
    return scope.limit ? open.limit(scope.limit) : open
  }
  return q
    .where("tasks.workspaceId", "=", scope.workspaceId)
    .where("tasks.status", "!=", "complete")
    .where("tasks.dueAt", "is not", null)
    .where("tasks.dueAt", "<=", scope.dueThrough)
    .orderBy("tasks.dueAt")
    .orderBy("tasks.createdAt")
    .orderBy("tasks.id")
    .limit(scope.limit)
}

// Builds summaries with a fixed number of queries (tasks, assignees, tags, subtask counts,
// pull requests).
// By ids the result keeps the order of the ids; by project it is in board order (each status
// column reads top to bottom); assigned work is most recently updated first and due work is
// soonest due first.
// Later features add data here, not new round trips.
async function summarise(db: Db, scope: TaskScope): Promise<TaskSummary[]> {
  if ("ids" in scope && scope.ids.length === 0) return []

  const [tasks, assignees, tags, subtasks, pullRequests, blockers] = await Promise.all([
    db
      .selectFrom("tasks")
      .innerJoin("projects", "projects.id", "tasks.projectId")
      // The reviewer and tester come from the same row, with their names, so they cost no round trip.
      .leftJoin("users as reviewer", "reviewer.id", "tasks.reviewedBy")
      .leftJoin("users as tester", "tester.id", "tasks.testedBy")
      .select([
        "tasks.id",
        "tasks.projectId",
        "tasks.number",
        "tasks.title",
        "tasks.body",
        "tasks.status",
        "tasks.priority",
        "tasks.size",
        "tasks.dueAt",
        "tasks.parentTaskId",
        "tasks.position",
        "tasks.createdAt",
        "tasks.updatedAt",
        "projects.key as projectKey",
        "tasks.reviewedBySet",
        "tasks.testedBySet",
        "reviewer.id as reviewerId",
        "reviewer.name as reviewerName",
        "reviewer.avatarUrl as reviewerAvatarUrl",
        "tester.id as testerId",
        "tester.name as testerName",
        "tester.avatarUrl as testerAvatarUrl",
      ])
      .where("tasks.id", "in", scopedIds(db, scope))
      .$call((q) => {
        if ("assigneeId" in scope) return q.orderBy("tasks.updatedAt", "desc").orderBy("tasks.id")
        if ("dueThrough" in scope) {
          return q.orderBy("tasks.dueAt").orderBy("tasks.createdAt").orderBy("tasks.id")
        }
        return q.orderBy("tasks.number", "desc")
      })
      .execute(),
    db
      .selectFrom("taskAssignees")
      .innerJoin("users", "users.id", "taskAssignees.userId")
      .select(["taskAssignees.taskId", "users.id", "users.name", "users.avatarUrl"])
      .where("taskAssignees.taskId", "in", scopedIds(db, scope))
      .orderBy("users.name")
      .execute(),
    db
      .selectFrom("taskTags")
      .innerJoin("tags", "tags.id", "taskTags.tagId")
      .select(["taskTags.taskId", "tags.id", "tags.name", "tags.color"])
      .where("taskTags.taskId", "in", scopedIds(db, scope))
      .orderBy("tags.name")
      .execute(),
    db
      .selectFrom("tasks")
      .select([
        "parentTaskId",
        sql<number | string>`count(*)`.as("total"),
        sql<number | string>`sum(case when status = 'complete' then 1 else 0 end)`.as("done"),
      ])
      .where("parentTaskId", "in", scopedIds(db, scope))
      .groupBy("parentTaskId")
      .execute(),
    db
      .selectFrom("taskPullRequests")
      .leftJoin("users", "users.id", "taskPullRequests.linkedBy")
      .leftJoin("users as releasers", "releasers.id", "taskPullRequests.releasedBy")
      .select([
        "taskPullRequests.id",
        "taskPullRequests.taskId",
        "taskPullRequests.repo",
        "taskPullRequests.number",
        "taskPullRequests.url",
        "taskPullRequests.title",
        "taskPullRequests.author",
        "taskPullRequests.state",
        "taskPullRequests.baseBranch",
        "taskPullRequests.releasedTo",
        "taskPullRequests.source",
        "users.id as linkedById",
        "users.name as linkedByName",
        "users.avatarUrl as linkedByAvatarUrl",
        "releasers.id as releasedById",
        "releasers.name as releasedByName",
        "releasers.avatarUrl as releasedByAvatarUrl",
      ])
      .where("taskPullRequests.taskId", "in", scopedIds(db, scope))
      .orderBy("taskPullRequests.createdAt")
      .execute(),
    loadBlockers(db, scopedIds(db, scope)),
  ])

  // Not in SQL: see tasks/order.ts.
  if ("projectId" in scope) tasks.sort(byBoardOrder)

  const assigneesByTask = groupBy(assignees, (a) => a.taskId)
  const tagsByTask = groupBy(tags, (t) => t.taskId)
  const countsByTask = new Map(subtasks.map((s) => [s.parentTaskId, s]))
  const pullRequestsByTask = groupBy(pullRequests, (p) => p.taskId)

  const summaries = tasks.map((t): TaskSummary => {
    const counts = countsByTask.get(t.id)
    return {
      id: t.id,
      projectId: t.projectId,
      number: t.number,
      key: `${t.projectKey}-${t.number}`,
      title: t.title,
      body: t.body,
      status: t.status as Status,
      priority: t.priority as Priority | null,
      size: t.size as Size | null,
      dueAt: t.dueAt,
      parentTaskId: t.parentTaskId,
      assignees: (assigneesByTask.get(t.id) ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        avatarUrl: a.avatarUrl,
      })),
      tags: (tagsByTask.get(t.id) ?? []).map((g) => ({ id: g.id, name: g.name, color: g.color })),
      subtaskCount: Number(counts?.total ?? 0),
      subtaskDoneCount: Number(counts?.done ?? 0),
      pullRequests: (pullRequestsByTask.get(t.id) ?? []).map(
        ({
          taskId,
          linkedById,
          linkedByName,
          linkedByAvatarUrl,
          releasedById,
          releasedByName,
          releasedByAvatarUrl,
          ...pr
        }) => ({
          ...pr,
          releasedBy: releasedById
            ? {
                id: releasedById,
                name: releasedByName ?? "",
                avatarUrl: releasedByAvatarUrl ?? null,
              }
            : null,
          linkedBy: linkedById
            ? { id: linkedById, name: linkedByName ?? "", avatarUrl: linkedByAvatarUrl ?? null }
            : null,
        }),
      ),
      blockedBy: blockers.blockedBy.get(t.id) ?? [],
      blocks: blockers.blocks.get(t.id) ?? [],
      // Unanswered leaves the key out; "nobody" is an explicit null.
      ...(t.reviewedBySet === 1 && {
        reviewedBy: t.reviewerId
          ? { id: t.reviewerId, name: t.reviewerName ?? "", avatarUrl: t.reviewerAvatarUrl }
          : null,
      }),
      ...(t.testedBySet === 1 && {
        testedBy: t.testerId
          ? { id: t.testerId, name: t.testerName ?? "", avatarUrl: t.testerAvatarUrl }
          : null,
      }),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    }
  })

  if (!("ids" in scope)) return summaries
  const byId = new Map(summaries.map((t) => [t.id, t]))
  return scope.ids.flatMap((id) => byId.get(id) ?? [])
}

export const loadTaskSummaries = (db: Db, ids: string[]) => summarise(db, { ids })

export const listAssignedTaskSummaries = (
  db: Db,
  workspaceId: string,
  assigneeId: string,
  opts: { excludeComplete?: boolean; limit?: number } = {},
) => summarise(db, { workspaceId, assigneeId, ...opts })

// Incomplete tasks in the workspace that are overdue or due on or before `through` (YYYY-MM-DD).
export const listDueTaskSummaries = (
  db: Db,
  workspaceId: string,
  dueThrough: string,
  limit: number,
) => summarise(db, { workspaceId, dueThrough, limit })

export const listProjectTaskSummaries = (db: Db, projectId: string, topLevelOnly = true) =>
  summarise(db, { projectId, topLevel: topLevelOnly })

export async function loadTaskDetail(db: Db, taskId: string): Promise<TaskDetail> {
  const [summary] = await loadTaskSummaries(db, [taskId])
  if (!summary) throw new ApiError("NOT_FOUND", "Task not found")

  const task = await db
    .selectFrom("tasks")
    .innerJoin("users as creator", "creator.id", "tasks.createdBy")
    .select([
      "tasks.workspaceId",
      "creator.id as creatorId",
      "creator.name as creatorName",
      "creator.avatarUrl as creatorAvatarUrl",
    ])
    .where("tasks.id", "=", taskId)
    .executeTakeFirstOrThrow()

  const [project, parent, children, relationships, customFields, bug] = await Promise.all([
    db
      .selectFrom("projects")
      .select(["id", "name", "key", "workspaceId"])
      .where("id", "=", summary.projectId)
      .executeTakeFirstOrThrow(),
    summary.parentTaskId
      ? db
          .selectFrom("tasks")
          .innerJoin("projects", "projects.id", "tasks.projectId")
          .select(["tasks.id", "tasks.number", "tasks.title", "tasks.status", "projects.key"])
          .where("tasks.id", "=", summary.parentTaskId)
          .executeTakeFirst()
      : undefined,
    db
      .selectFrom("tasks")
      .select("id")
      .where("parentTaskId", "=", taskId)
      .orderBy("createdAt")
      .execute(),
    loadRelationships(db, { id: taskId, workspaceId: task.workspaceId }),
    loadCustomFieldValues(db, taskId),
    loadTaskBug(db, taskId),
  ])

  return {
    ...summary,
    project,
    parent: parent
      ? {
          id: parent.id,
          key: `${parent.key}-${parent.number}`,
          title: parent.title,
          status: parent.status as Status,
        }
      : null,
    subtasks: await loadTaskSummaries(
      db,
      children.map((c) => c.id),
    ),
    ...relationships,
    customFields,
    bug,
    createdBy: {
      id: task.creatorId,
      name: task.creatorName ?? "",
      avatarUrl: task.creatorAvatarUrl,
    },
  }
}

// Resolves a KEY-n identifier within one workspace; the caller checks membership first.
export async function findTaskIdByKey(
  db: Db,
  workspaceId: string,
  key: string,
): Promise<string | undefined> {
  const [, projectKey, number] = TASK_KEY_PATTERN.exec(key) ?? []
  if (!projectKey || !number) return undefined
  const row = await db
    .selectFrom("tasks")
    .innerJoin("projects", "projects.id", "tasks.projectId")
    .select("tasks.id")
    .where("projects.workspaceId", "=", workspaceId)
    .where("projects.key", "=", projectKey.toUpperCase())
    .where("tasks.number", "=", Number(number))
    .executeTakeFirst()
  return row?.id
}

// Authorization for task-scoped routes (member of the task's workspace, else NOT_FOUND).
export async function requireTask(
  db: Db,
  userId: string,
  taskId: string,
): Promise<{ task: TaskRow; role: Role }> {
  const row = await db
    .selectFrom("tasks")
    .leftJoin("workspaceMembers", (join) =>
      join
        .onRef("workspaceMembers.workspaceId", "=", "tasks.workspaceId")
        .on("workspaceMembers.userId", "=", userId),
    )
    .selectAll("tasks")
    .select("workspaceMembers.role")
    .where("tasks.id", "=", taskId)
    .executeTakeFirst()
  if (!row?.role) throw new ApiError("NOT_FOUND", "Task not found")
  const { role, ...task } = row
  return { task, role }
}

async function assertAssignees(db: Db, workspaceId: string, userIds: string[]) {
  if (userIds.length === 0) return
  const rows = await db
    .selectFrom("workspaceMembers")
    .select("userId")
    .where("workspaceId", "=", workspaceId)
    .where("userId", "in", userIds)
    .execute()
  if (rows.length !== userIds.length) {
    throw new ApiError("VALIDATION_ERROR", "assigneeIds: every assignee must be a workspace member")
  }
}

// Reviewer and tester must belong to the workspace; null (nobody) and undefined (untouched) pass.
async function assertSignoffs(
  db: Db,
  workspaceId: string,
  { reviewedById, testedById }: { reviewedById?: string | null; testedById?: string | null },
) {
  const named: { name: string; id: string }[] = []
  if (reviewedById) named.push({ name: "reviewedById", id: reviewedById })
  if (testedById) named.push({ name: "testedById", id: testedById })
  if (named.length === 0) return
  const rows = await db
    .selectFrom("workspaceMembers")
    .select("userId")
    .where("workspaceId", "=", workspaceId)
    .where(
      "userId",
      "in",
      named.map((n) => n.id),
    )
    .execute()
  const members = new Set(rows.map((r) => r.userId))
  for (const { name, id } of named) {
    if (!members.has(id))
      throw new ApiError("VALIDATION_ERROR", `${name}: must be a workspace member`)
  }
}

// A top-level task can only be completed once both questions have an answer (a subtask is a
// step of its parent and is exempt). Checked against the task as it will be after the write.
function assertSignedOff(signoffs: { reviewedBySet: number; testedBySet: number }) {
  if (!signoffs.reviewedBySet || !signoffs.testedBySet) {
    throw new ApiError("VALIDATION_ERROR", SIGNOFF_REQUIRED)
  }
}

async function assertTags(db: Db, workspaceId: string, tagIds: string[]) {
  if (tagIds.length === 0) return
  const rows = await db
    .selectFrom("tags")
    .select("id")
    .where("workspaceId", "=", workspaceId)
    .where("id", "in", tagIds)
    .execute()
  if (rows.length !== tagIds.length) {
    throw new ApiError("VALIDATION_ERROR", "tagIds: every tag must belong to this workspace")
  }
}

// Applied as a diff so the people who stay assigned keep their assignment interval; those
// removed have theirs closed at `ts` and those added get one opened. Returns those added.
async function replaceAssignees(
  db: Db,
  taskId: string,
  userIds: string[],
  ts: string,
): Promise<string[]> {
  const current = await db
    .selectFrom("taskAssignees")
    .select("userId")
    .where("taskId", "=", taskId)
    .execute()
  const before = new Set(current.map((r) => r.userId))
  const removed = [...before].filter((id) => !userIds.includes(id))
  const added = userIds.filter((id) => !before.has(id))

  if (removed.length > 0) {
    await db
      .deleteFrom("taskAssignees")
      .where("taskId", "=", taskId)
      .where("userId", "in", removed)
      .execute()
    await db
      .updateTable("taskAssignments")
      .set({ unassignedAt: ts })
      .where("taskId", "=", taskId)
      .where("userId", "in", removed)
      .where("unassignedAt", "is", null)
      .execute()
  }
  if (added.length > 0) {
    await db
      .insertInto("taskAssignees")
      .values(added.map((userId) => ({ taskId, userId })))
      .execute()
    await db
      .insertInto("taskAssignments")
      .values(
        added.map((userId) => ({
          id: newId(),
          taskId,
          userId,
          assignedAt: ts,
          unassignedAt: null,
        })),
      )
      .execute()
  }
  return added
}

async function replaceTags(db: Db, taskId: string, tagIds: string[]) {
  await db.deleteFrom("taskTags").where("taskId", "=", taskId).execute()
  if (tagIds.length > 0) {
    await db
      .insertInto("taskTags")
      .values(tagIds.map((tagId) => ({ taskId, tagId })))
      .execute()
  }
}

const unique = (ids: string[] | undefined) => [...new Set(ids ?? [])]

// `bugId` links the task to that bug rather than opening a new one (a regression task).
export async function createTask(
  db: Db,
  userId: string,
  project: ProjectRow,
  input: CreateTaskInput,
  bugId?: string,
): Promise<string> {
  const assigneeIds = unique(input.assigneeIds)
  const tagIds = unique(input.tagIds)

  return inTransaction(db, async (trx) => {
    if (input.parentTaskId) {
      const parent = await trx
        .selectFrom("tasks")
        .select(["projectId", "parentTaskId"])
        .where("id", "=", input.parentTaskId)
        .executeTakeFirst()
      if (!parent || parent.projectId !== project.id) {
        throw new ApiError("VALIDATION_ERROR", "parentTaskId: parent must be in the same project")
      }
      if (parent.parentTaskId) {
        throw new ApiError("VALIDATION_ERROR", "parentTaskId: subtasks cannot have subtasks")
      }
    }
    await assertAssignees(trx, project.workspaceId, assigneeIds)
    await assertTags(trx, project.workspaceId, tagIds)
    await assertSignoffs(trx, project.workspaceId, input)
    const signoffs = {
      reviewedBySet: input.reviewedById === undefined ? 0 : 1,
      testedBySet: input.testedById === undefined ? 0 : 1,
    }
    if (input.status === "complete" && !input.parentTaskId) assertSignedOff(signoffs)

    // The increment and the insert share a transaction, so numbers are gap-free and unique.
    const { taskCounter } = await trx
      .updateTable("projects")
      .set((eb) => ({ taskCounter: eb("taskCounter", "+", 1) }))
      .where("id", "=", project.id)
      .returning("taskCounter")
      .executeTakeFirstOrThrow()

    // New tasks go to the top of their column.
    const position = await positionFor(
      trx,
      { projectId: project.id, parentTaskId: input.parentTaskId ?? null, status: input.status },
      "first",
    )

    const id = newId()
    const ts = now()
    await trx
      .insertInto("tasks")
      .values({
        id,
        workspaceId: project.workspaceId,
        projectId: project.id,
        parentTaskId: input.parentTaskId ?? null,
        number: taskCounter,
        title: input.title,
        body: input.body ?? null,
        status: input.status,
        priority: input.priority ?? null,
        size: input.size ?? null,
        dueAt: input.dueAt ?? null,
        position,
        reviewedBy: input.reviewedById ?? null,
        testedBy: input.testedById ?? null,
        ...signoffs,
        createdBy: userId,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await trx
      .insertInto("taskStatusHistory")
      .values({
        id: newId(),
        taskId: id,
        fromStatus: null,
        toStatus: input.status,
        updatedAt: ts,
        updatedBy: userId,
      })
      .execute()
    await replaceAssignees(trx, id, assigneeIds, ts)
    await replaceTags(trx, id, tagIds)
    if (tagIds.length > 0) await syncTaskBug(trx, userId, id, bugId)
    if (input.customFields) {
      await applyCustomFields(trx, { id, projectId: project.id }, input.customFields)
    }
    return id
  })
}

const insertHistory = (
  trx: Db,
  taskId: string,
  from: string | null,
  to: Status,
  userId: string,
  ts: string,
) =>
  trx
    .insertInto("taskStatusHistory")
    .values({
      id: newId(),
      taskId,
      fromStatus: from,
      toStatus: to,
      updatedAt: ts,
      updatedBy: userId,
    })
    .execute()

// Applies every field of the patch in one transaction, writing the task row (and its
// updatedAt) once at the end; a rejected value rolls everything back. Moving a card within
// its column changes only its position, which is not an edit and leaves updatedAt alone.
// Returns the people newly assigned.
export async function updateTask(
  db: Db,
  userId: string,
  task: TaskRow,
  patch: PatchTaskInput,
): Promise<string[]> {
  return inTransaction(db, async (trx) => {
    if (patch.assigneeIds) await assertAssignees(trx, task.workspaceId, unique(patch.assigneeIds))
    if (patch.tagIds) await assertTags(trx, task.workspaceId, unique(patch.tagIds))
    await assertSignoffs(trx, task.workspaceId, patch)
    if (patch.body !== undefined) await deleteDroppedImages(trx, task.id, patch.body)

    const ts = now()
    const { placement } = patch
    const set: Updateable<TaskTable> = {
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.body !== undefined && { body: patch.body }),
      ...(patch.priority !== undefined && { priority: patch.priority }),
      ...(patch.size !== undefined && { size: patch.size }),
      ...(patch.dueAt !== undefined && { dueAt: patch.dueAt }),
      ...(patch.reviewedById !== undefined && {
        reviewedBy: patch.reviewedById,
        reviewedBySet: 1,
      }),
      ...(patch.testedById !== undefined && { testedBy: patch.testedById, testedBySet: 1 }),
    }
    let changed =
      Object.keys(set).length > 0 ||
      patch.assigneeIds !== undefined ||
      patch.tagIds !== undefined ||
      patch.customFields !== undefined

    let moved = false
    if (patch.status !== undefined || placement !== undefined) {
      const current = await trx
        .selectFrom("tasks")
        .select(["status", "reviewedBySet", "testedBySet"])
        .where("id", "=", task.id)
        .executeTakeFirstOrThrow()
      const status = patch.status ?? (current.status as Status)
      const column = { projectId: task.projectId, parentTaskId: task.parentTaskId, status }
      if (current.status !== status) {
        // The same write may answer the questions, so check them as they will be afterwards.
        if (status === "complete" && !task.parentTaskId) {
          assertSignedOff({
            reviewedBySet: set.reviewedBySet ?? current.reviewedBySet,
            testedBySet: set.testedBySet ?? current.testedBySet,
          })
        }
        set.status = status
        await insertHistory(trx, task.id, current.status, status, userId, ts)
        changed = true
        set.position = await positionFor(trx, column, placement ?? "first", task.id)
      } else if (placement !== undefined) {
        set.position = await positionFor(trx, column, placement, task.id)
        moved = true
      }
    }

    const assigned = patch.assigneeIds
      ? await replaceAssignees(trx, task.id, unique(patch.assigneeIds), ts)
      : []
    if (patch.tagIds) await replaceTags(trx, task.id, unique(patch.tagIds))
    if (patch.customFields) await applyCustomFields(trx, task, patch.customFields)
    if (changed || moved) {
      await trx
        .updateTable("tasks")
        .set(changed ? { ...set, updatedAt: ts } : set)
        .where("id", "=", task.id)
        .execute()
    }
    if (patch.tagIds) await syncTaskBug(trx, userId, task.id)
    return assigned
  })
}

export async function listHistory(db: Db, taskId: string): Promise<HistoryEntry[]> {
  const rows = await db
    .selectFrom("taskStatusHistory")
    .innerJoin("users", "users.id", "taskStatusHistory.updatedBy")
    .select([
      "taskStatusHistory.id",
      "taskStatusHistory.fromStatus",
      "taskStatusHistory.toStatus",
      "taskStatusHistory.updatedAt",
      "users.id as userId",
      "users.name",
      "users.avatarUrl",
    ])
    .where("taskStatusHistory.taskId", "=", taskId)
    .orderBy("taskStatusHistory.updatedAt")
    .execute()
  return rows.map((r) => ({
    id: r.id,
    fromStatus: r.fromStatus as Status | null,
    toStatus: r.toStatus as Status,
    updatedAt: r.updatedAt,
    updatedBy: { id: r.userId, name: r.name, avatarUrl: r.avatarUrl },
  }))
}

export type TaskWithProject = TaskSummary & { project: { id: string; name: string; key: string } }

// Adds the project ref to summaries with a single extra query.
export async function withProjects(db: Db, tasks: TaskSummary[]): Promise<TaskWithProject[]> {
  if (tasks.length === 0) return []
  const projects = await db
    .selectFrom("projects")
    .select(["id", "name", "key"])
    .where("id", "in", [...new Set(tasks.map((t) => t.projectId))])
    .execute()
  const byId = new Map(projects.map((p) => [p.id, p]))
  return tasks.flatMap((t) => {
    const project = byId.get(t.projectId)
    return project ? [{ ...t, project }] : []
  })
}
