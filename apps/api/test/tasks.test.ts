import { describe, expect, test } from "bun:test"
import { SIGNOFF_REQUIRED } from "../src/tasks/schemas"
import { loadTaskSummaries } from "../src/tasks/service"
import { addMember, addTag, createTestApp, setupProject, signIn, userId } from "./helpers"

async function setup(email = "owner@example.com") {
  const t = await createTestApp()
  const ctx = await setupProject(t, email)
  const create = async (body: Record<string, unknown> = { title: "Task" }) => {
    const res = await ctx.owner.call("POST", `/api/projects/${ctx.project.id}/tasks`, body)
    expect(res.status).toBe(201)
    return res.body.task as { id: string; number: number; key: string }
  }
  return { t, ...ctx, create }
}

describe("task creation", () => {
  test("applies defaults and records the initial history row", async () => {
    const { owner, workspaceId, project, create } = await setup()
    const task = await create({ title: "  First  " })
    const res = await owner.call("GET", `/api/tasks/${task.id}`)
    expect(res.body.task).toMatchObject({
      title: "First",
      status: "todo",
      priority: null,
      size: null,
      dueAt: null,
      body: null,
      parentTaskId: null,
      assignees: [],
      tags: [],
      subtaskCount: 0,
      subtaskDoneCount: 0,
      key: `${project.key}-1`,
      project: { id: project.id, name: "Website", key: project.key, workspaceId },
      parent: null,
      subtasks: [],
      createdBy: { name: "owner" },
    })

    const history = await owner.call("GET", `/api/tasks/${task.id}/history`)
    expect(history.body.history).toHaveLength(1)
    expect(history.body.history[0]).toMatchObject({
      fromStatus: null,
      toStatus: "todo",
      updatedBy: { name: "owner" },
    })
  })

  test("numbers increment per project and are independent between projects", async () => {
    const { owner, workspaceId, project, create } = await setup()
    const a = await create()
    const b = await create()
    expect([a.number, b.number]).toEqual([1, 2])
    expect(b.key).toBe(`${project.key}-2`)

    const other = await owner.call("POST", `/api/workspaces/${workspaceId}/projects`, {
      name: "Other",
    })
    const first = await owner.call("POST", `/api/projects/${other.body.project.id}/tasks`, {
      title: "x",
    })
    expect(first.body.task.number).toBe(1)
  })

  // The counter bump and the (project, number) unique constraint keep numbers distinct;
  // this checks that outcome, not true parallelism (SQLite serialises the transactions).
  test("simultaneous creates end up with distinct, gap-free numbers", async () => {
    const { create } = await setup()
    const tasks = await Promise.all([create(), create(), create(), create()])
    expect(tasks.map((x) => x.number).sort()).toEqual([1, 2, 3, 4])
  })

  test("a failed create does not consume a number", async () => {
    const { owner, project, create } = await setup()
    const bad = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
      title: "x",
      assigneeIds: ["not-a-member"],
    })
    expect(bad.status).toBe(400)
    expect((await create()).number).toBe(1)
  })

  test("accepts an initial status, priority, size, due date, body, assignees and tags", async () => {
    const { t, owner, workspaceId, project } = await setup()
    const me = await userId(t, "owner@example.com")
    const tag = await addTag(t, workspaceId, "bug")
    const res = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
      title: "Full",
      status: "in_progress",
      priority: "high",
      size: "xl",
      dueAt: "2026-12-31",
      body: "Details",
      assigneeIds: [me],
      tagIds: [tag],
    })
    expect(res.body.task).toMatchObject({
      status: "in_progress",
      priority: "high",
      size: "xl",
      dueAt: "2026-12-31",
      assignees: [{ id: me, name: "owner" }],
      tags: [{ id: tag, name: "bug", color: "blue" }],
    })
    const history = await owner.call("GET", `/api/tasks/${res.body.task.id}/history`)
    expect(history.body.history[0]).toMatchObject({ fromStatus: null, toStatus: "in_progress" })
  })

  test.each([
    ["empty title", { title: "" }],
    ["bad status", { title: "x", status: "doing" }],
    ["bad priority", { title: "x", priority: "critical" }],
    ["bad size", { title: "x", size: "xxl" }],
    ["bad date", { title: "x", dueAt: "12/31/2026" }],
    ["impossible date", { title: "x", dueAt: "2026-02-31" }],
    ["unknown parent", { title: "x", parentTaskId: "nope" }],
    ["tag from nowhere", { title: "x", tagIds: ["nope"] }],
  ])("rejects %s", async (_l, payload) => {
    const { owner, project } = await setup()
    const res = await owner.call("POST", `/api/projects/${project.id}/tasks`, payload)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe("VALIDATION_ERROR")
  })
})

describe("subtasks", () => {
  test("parent must be a top-level task in the same project", async () => {
    const { owner, workspaceId, project, create } = await setup()
    const parent = await create({ title: "Parent" })
    const child = await create({ title: "Child", parentTaskId: parent.id })

    const grandchild = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
      title: "G",
      parentTaskId: child.id,
    })
    expect(grandchild.status).toBe(400)

    const other = await owner.call("POST", `/api/workspaces/${workspaceId}/projects`, {
      name: "Other",
    })
    const cross = await owner.call("POST", `/api/projects/${other.body.project.id}/tasks`, {
      title: "X",
      parentTaskId: parent.id,
    })
    expect(cross.status).toBe(400)
  })

  test("list shows top-level only; detail lists subtasks; parent shows progress counts", async () => {
    const { owner, project, create } = await setup()
    const parent = await create({ title: "Parent" })
    const c1 = await create({ title: "C1", parentTaskId: parent.id })
    await create({ title: "C2", parentTaskId: parent.id })
    await owner.call("PATCH", `/api/tasks/${c1.id}`, { status: "complete" })

    const list = await owner.call("GET", `/api/projects/${project.id}/tasks`)
    expect(list.body.tasks).toHaveLength(1)
    expect(list.body.tasks[0]).toMatchObject({
      id: parent.id,
      subtaskCount: 2,
      subtaskDoneCount: 1,
    })

    const detail = await owner.call("GET", `/api/tasks/${parent.id}`)
    expect(detail.body.task.subtasks.map((s: { title: string }) => s.title)).toEqual(["C1", "C2"])
    const child = await owner.call("GET", `/api/tasks/${c1.id}`)
    expect(child.body.task.parent).toMatchObject({ id: parent.id, title: "Parent", status: "todo" })
  })

  test("deleting a parent deletes its subtasks", async () => {
    const { owner, create } = await setup()
    const parent = await create({ title: "Parent" })
    const child = await create({ title: "Child", parentTaskId: parent.id })
    expect((await owner.call("DELETE", `/api/tasks/${parent.id}`)).status).toBe(204)
    expect((await owner.call("GET", `/api/tasks/${child.id}`)).status).toBe(404)
  })
})

describe("task list", () => {
  test("is ordered newest first", async () => {
    const { owner, project, create } = await setup()
    await create({ title: "one" })
    await create({ title: "two" })
    await create({ title: "three" })
    const list = await owner.call("GET", `/api/projects/${project.id}/tasks`)
    expect(list.body.tasks.map((x: { title: string }) => x.title)).toEqual(["three", "two", "one"])
  })
})

describe("updating tasks", () => {
  test("PATCH changes scalar fields and null clears the optional ones", async () => {
    const { owner, create } = await setup()
    const task = await create({
      title: "Old",
      priority: "low",
      size: "s",
      dueAt: "2026-01-01",
      body: "b",
    })
    const res = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      title: " New ",
      priority: "urgent",
      size: "l",
      dueAt: "2027-02-03",
    })
    expect(res.status).toBe(200)
    expect(res.body.task).toMatchObject({
      title: "New",
      priority: "urgent",
      size: "l",
      dueAt: "2027-02-03",
    })

    const cleared = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      priority: null,
      size: null,
      dueAt: null,
      body: null,
    })
    expect(cleared.body.task).toMatchObject({ priority: null, size: null, dueAt: null })
    expect((await owner.call("GET", `/api/tasks/${task.id}`)).body.task.body).toBeNull()
  })

  test("status changes append history in order, and no-ops add nothing", async () => {
    const { owner, create } = await setup()
    const task = await create()
    await owner.call("PATCH", `/api/tasks/${task.id}`, { status: "in_progress" })
    await owner.call("PATCH", `/api/tasks/${task.id}`, { status: "in_progress", title: "Same" })
    await owner.call("PATCH", `/api/tasks/${task.id}`, {
      status: "complete",
      reviewedById: null,
      testedById: null,
    })

    const { history } = (await owner.call("GET", `/api/tasks/${task.id}/history`)).body
    expect(
      history.map((h: { fromStatus: string | null; toStatus: string }) => [
        h.fromStatus,
        h.toStatus,
      ]),
    ).toEqual([
      [null, "todo"],
      ["todo", "in_progress"],
      ["in_progress", "complete"],
    ])
  })

  test("a rejected PATCH changes nothing, including status and history", async () => {
    const { t, owner, create } = await setup()
    const task = await create({ title: "Keep" })
    await signIn(t.app, "stranger@example.com")
    const strangerId = await userId(t, "stranger@example.com")

    const res = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      title: "Changed",
      status: "complete",
      reviewedById: null,
      testedById: null,
      assigneeIds: [strangerId],
    })
    expect(res.status).toBe(400)

    const after = await owner.call("GET", `/api/tasks/${task.id}`)
    expect(after.body.task).toMatchObject({ title: "Keep", status: "todo" })
    const { history } = (await owner.call("GET", `/api/tasks/${task.id}/history`)).body
    expect(history).toHaveLength(1)
  })

  test("an invalid status is rejected before anything is written", async () => {
    const { owner, create } = await setup()
    const task = await create()
    const res = await owner.call("PATCH", `/api/tasks/${task.id}`, { status: "done" })
    expect(res.status).toBe(400)
    const { history } = (await owner.call("GET", `/api/tasks/${task.id}/history`)).body
    expect(history).toHaveLength(1)
  })

  test.each([
    ["empty title", { title: "" }],
    ["blank title", { title: "  " }],
    ["bad date format", { dueAt: "tomorrow" }],
    ["impossible date", { dueAt: "2026-13-01" }],
    ["bad priority", { priority: "someday" }],
    ["bad size", { size: "huge" }],
    ["unknown assignee", { assigneeIds: ["ghost"] }],
    ["unknown tag", { tagIds: ["ghost"] }],
  ])("rejects %s", async (_l, payload) => {
    const { owner, create } = await setup()
    const task = await create()
    const res = await owner.call("PATCH", `/api/tasks/${task.id}`, payload)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe("VALIDATION_ERROR")
  })

  test("assignees and tags are replaced as sets and show in summaries", async () => {
    const { t, owner, workspaceId, project, create } = await setup()
    await signIn(t.app, "second@example.com", "Bea")
    await addMember(t, workspaceId, "second@example.com")
    const me = await userId(t, "owner@example.com")
    const bea = await userId(t, "second@example.com")
    const bug = await addTag(t, workspaceId, "bug")
    const ux = await addTag(t, workspaceId, "ux")
    const task = await create()

    const set = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      assigneeIds: [me, bea, bea],
      tagIds: [ux, bug],
    })
    expect(set.body.task.assignees.map((a: { name: string }) => a.name)).toEqual(["Bea", "owner"])
    expect(set.body.task.tags.map((g: { name: string }) => g.name)).toEqual(["bug", "ux"])

    const list = await owner.call("GET", `/api/projects/${project.id}/tasks`)
    expect(list.body.tasks[0].assignees).toHaveLength(2)

    const replaced = await owner.call("PATCH", `/api/tasks/${task.id}`, {
      assigneeIds: [bea],
      tagIds: [],
    })
    expect(replaced.body.task.assignees.map((a: { id: string }) => a.id)).toEqual([bea])
    expect(replaced.body.task.tags).toEqual([])

    const untouched = await owner.call("PATCH", `/api/tasks/${task.id}`, { title: "Renamed" })
    expect(untouched.body.task.assignees).toHaveLength(1)
  })

  test("assignment intervals follow the assignees; people who stay keep theirs", async () => {
    const { t, owner, workspaceId, create } = await setup()
    await signIn(t.app, "second@example.com", "Bea")
    await addMember(t, workspaceId, "second@example.com")
    const me = await userId(t, "owner@example.com")
    const bea = await userId(t, "second@example.com")
    const task = await create({ title: "x", assigneeIds: [me] })
    const intervals = () =>
      t.db
        .selectFrom("taskAssignments")
        .select(["id", "userId", "assignedAt", "unassignedAt"])
        .where("taskId", "=", task.id)
        .orderBy("assignedAt")
        .execute()

    const [mine] = await intervals()
    expect(mine).toMatchObject({ userId: me, unassignedAt: null })
    const created = await t.db
      .selectFrom("tasks")
      .select("createdAt")
      .where("id", "=", task.id)
      .executeTakeFirstOrThrow()
    expect(mine?.assignedAt).toBe(created.createdAt)

    await owner.call("PATCH", `/api/tasks/${task.id}`, { assigneeIds: [me, bea] })
    await owner.call("PATCH", `/api/tasks/${task.id}`, { assigneeIds: [bea] })
    await owner.call("PATCH", `/api/tasks/${task.id}`, { assigneeIds: [bea, me] })

    const rows = await intervals()
    expect(rows.map((r) => [r.userId, r.unassignedAt === null])).toEqual([
      [me, false],
      [bea, true],
      [me, true],
    ])
    // One row for Bea across the PATCHes that kept her; my first one was closed, not replaced.
    expect(rows[0]?.id).toBe(mine?.id as string)
    expect((rows[0]?.unassignedAt as string) > (rows[1]?.assignedAt as string)).toBe(true)

    // A rejected PATCH leaves the intervals alone.
    await owner.call("PATCH", `/api/tasks/${task.id}`, { title: "", assigneeIds: [] })
    expect(await intervals()).toEqual(rows)
  })

  test("tags from another workspace cannot be attached", async () => {
    const t = await createTestApp()
    const a = await setupProject(t, "a@example.com")
    const b = await setupProject(t, "b@example.com")
    const tag = await addTag(t, b.workspaceId, "theirs")
    const task = await a.owner.call("POST", `/api/projects/${a.project.id}/tasks`, { title: "x" })
    const res = await a.owner.call("PATCH", `/api/tasks/${task.body.task.id}`, { tagIds: [tag] })
    expect(res.status).toBe(400)
  })

  test("summaries are batched: query count does not grow with the number of tasks", async () => {
    const { t, create } = await setup()
    const ids: string[] = []
    for (let i = 0; i < 12; i++) ids.push((await create({ title: `T${i}` })).id)

    const countQueries = async (taskIds: string[]) => {
      let count = 0
      const counting = t.db.withPlugin({
        transformQuery: (args) => {
          count++
          return args.node
        },
        transformResult: async (args) => args.result,
      })
      await loadTaskSummaries(counting, taskIds)
      return count
    }
    expect(await countQueries(ids.slice(0, 2))).toBe(await countQueries(ids))
  })
})

describe("task authorization", () => {
  test("every task route is 404 for someone outside the workspace", async () => {
    const { t, create } = await setup()
    const task = await create()
    const outsider = await signIn(t.app, "out@example.com")
    const calls: [string, string, unknown?][] = [
      ["GET", `/api/tasks/${task.id}`],
      ["PATCH", `/api/tasks/${task.id}`, { title: "Hacked" }],
      ["DELETE", `/api/tasks/${task.id}`],
      ["GET", `/api/tasks/${task.id}/history`],
    ]
    for (const [method, path, body] of calls) {
      const res = await outsider.call(method, path, body)
      expect([method, path, res.status]).toEqual([method, path, 404])
      expect(res.body.code).toBe("NOT_FOUND")
    }
  })

  test("a member of the workspace can edit and delete tasks", async () => {
    const { t, workspaceId, create } = await setup()
    const task = await create()
    const member = await signIn(t.app, "m@example.com")
    await addMember(t, workspaceId, "m@example.com")
    expect((await member.call("PATCH", `/api/tasks/${task.id}`, { title: "Mine" })).status).toBe(
      200,
    )
    const history = await member.call("GET", `/api/tasks/${task.id}/history`)
    expect(history.status).toBe(200)
    expect((await member.call("DELETE", `/api/tasks/${task.id}`)).status).toBe(204)
  })

  test("unauthenticated requests are 401", async () => {
    const { t } = await setup()
    const anon = await t.app.request("/api/tasks/whatever")
    expect(anon.status).toBe(401)
  })
})

describe("project task list", () => {
  test("includes each task's description so the board can search it", async () => {
    const { owner, project, create } = await setup()
    await create({ title: "With notes", body: "Cover the API" })
    await create({ title: "Without notes" })
    const res = await owner.call("GET", `/api/projects/${project.id}/tasks`)
    const bodies = Object.fromEntries(
      res.body.tasks.map((t: { title: string; body: string | null }) => [t.title, t.body]),
    )
    expect(bodies).toEqual({ "With notes": "Cover the API", "Without notes": null })
  })
})

describe("task by key", () => {
  const byKey = (workspaceId: string, key: string) =>
    `/api/workspaces/${workspaceId}/tasks/by-key/${key}`

  test("returns the same detail as the task route, ignoring case, for subtasks too", async () => {
    const { owner, workspaceId, project, create } = await setup()
    const parent = await create({ title: "Parent" })
    const child = await create({ title: "Child", parentTaskId: parent.id })

    for (const task of [parent, child]) {
      const res = await owner.call("GET", byKey(workspaceId, task.key.toLowerCase()))
      expect(res.status).toBe(200)
      expect(res.body).toEqual((await owner.call("GET", `/api/tasks/${task.id}`)).body)
    }
    expect(child.key).toBe(`${project.key}-2`)
  })

  test("unknown keys, unknown projects and malformed keys are 404", async () => {
    const { owner, workspaceId, project, create } = await setup()
    await create()
    for (const key of [`${project.key}-2`, "ZZZZ-1", `${project.key}-0`, "nonsense"]) {
      const res = await owner.call("GET", byKey(workspaceId, key))
      expect([key, res.status]).toEqual([key, 404])
      expect(res.body.code).toBe("NOT_FOUND")
    }
  })

  test("only resolves within the given workspace, and only for its members", async () => {
    const { t, owner, workspaceId, project, create } = await setup()
    const mine = await create({ title: "Mine" })
    // Another workspace with a project of the same key.
    const other = await setupProject(t, "other@example.com")
    expect(other.project.key).toBe(project.key)
    const theirs = await other.owner.call("POST", `/api/projects/${other.project.id}/tasks`, {
      title: "Theirs",
    })

    const own = await owner.call("GET", byKey(workspaceId, mine.key))
    expect(own.body.task.title).toBe("Mine")
    const foreign = await owner.call("GET", byKey(other.workspaceId, theirs.body.task.key))
    expect(foreign.status).toBe(404)
    expect(foreign.body.code).toBe("NOT_FOUND")
  })
})

describe("review and test sign-off", () => {
  const RULE = SIGNOFF_REQUIRED
  const nobody = { reviewedById: null, testedById: null }

  async function signoffSetup() {
    const s = await setup()
    await signIn(s.t.app, "ada@example.com", "Ada")
    const ada = await addMember(s.t, s.workspaceId, "ada@example.com")
    const ownerId = await userId(s.t, "owner@example.com")
    const patch = (id: string, body: Record<string, unknown>) =>
      s.owner.call("PATCH", `/api/tasks/${id}`, body)
    const detail = async (id: string) => (await s.owner.call("GET", `/api/tasks/${id}`)).body.task
    return { ...s, ada, ownerId, patch, detail }
  }

  test.each(["todo", "in_progress", "review"])(
    "a top-level task cannot move from %s to complete while unanswered",
    async (from) => {
      const { owner, create, patch, detail } = await signoffSetup()
      const task = await create({ title: "Keep", status: from })

      const res = await patch(task.id, { title: "Changed", status: "complete" })
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ code: "VALIDATION_ERROR", message: RULE })
      expect(await detail(task.id)).toMatchObject({ title: "Keep", status: from })
      const { history } = (await owner.call("GET", `/api/tasks/${task.id}/history`)).body
      expect(history).toHaveLength(1)
    },
  )

  test("an empty id is a malformed request, not an answer", async () => {
    const { project, owner, create, patch } = await signoffSetup()
    const task = await create()
    for (const field of ["reviewedById", "testedById"]) {
      const res = await patch(task.id, { [field]: "" })
      expect(res.status, field).toBe(400)
      expect(res.body.code).toBe("VALIDATION_ERROR")
      const made = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "New",
        [field]: "",
      })
      expect(made.status, field).toBe(400)
    }
  })

  test("answering only one of the two is not enough, and leaves no answer behind", async () => {
    const { create, patch, detail, ada } = await signoffSetup()
    const task = await create()
    expect((await patch(task.id, { status: "complete", reviewedById: ada })).status).toBe(400)
    expect((await patch(task.id, { status: "complete", testedById: null })).status).toBe(400)

    const after = await detail(task.id)
    expect(after.status).toBe("todo")
    expect("reviewedBy" in after).toBe(false)
    expect("testedBy" in after).toBe(false)
  })

  test("completes once both are answered, even if the answers came in earlier requests", async () => {
    const { create, patch, detail } = await signoffSetup()
    const task = await create()
    expect((await patch(task.id, nobody)).status).toBe(200)
    expect((await patch(task.id, { status: "complete" })).status).toBe(200)
    expect(await detail(task.id)).toMatchObject({
      status: "complete",
      reviewedBy: null,
      testedBy: null,
    })
  })

  test("one PATCH can answer both, complete and change other fields", async () => {
    const { create, patch, detail, ada } = await signoffSetup()
    const task = await create()
    const res = await patch(task.id, {
      status: "complete",
      reviewedById: ada,
      testedById: null,
      assigneeIds: [ada],
      placement: "last",
    })
    expect(res.status).toBe(200)
    expect(await detail(task.id)).toMatchObject({
      status: "complete",
      reviewedBy: { id: ada, name: "Ada" },
      testedBy: null,
      assignees: [{ id: ada }],
    })
  })

  test("a non-member answer fails the whole PATCH, so the task does not complete", async () => {
    const { t, create, patch, detail } = await signoffSetup()
    await signIn(t.app, "stranger@example.com")
    const stranger = await userId(t, "stranger@example.com")
    const task = await create()

    for (const field of ["reviewedById", "testedById"]) {
      const res = await patch(task.id, { status: "complete", ...nobody, [field]: stranger })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe("VALIDATION_ERROR")
      expect(res.body.message).toContain(field)
    }
    const after = await detail(task.id)
    expect(after.status).toBe("todo")
    expect("reviewedBy" in after).toBe(false)
  })

  test("subtasks complete without any answers", async () => {
    const { create, patch, detail } = await signoffSetup()
    const parent = await create({ title: "Parent" })
    const child = await create({ title: "Child", parentTaskId: parent.id })
    expect((await patch(child.id, { status: "complete" })).status).toBe(200)
    expect((await detail(child.id)).status).toBe("complete")

    const born = await create({ title: "Born done", parentTaskId: parent.id, status: "complete" })
    expect((await detail(born.id)).status).toBe("complete")
  })

  test("a top-level task can be created complete only with both answers", async () => {
    const { owner, project, ada, detail } = await signoffSetup()
    const post = (body: Record<string, unknown>) =>
      owner.call("POST", `/api/projects/${project.id}/tasks`, { title: "Done", ...body })

    for (const body of [
      { status: "complete" },
      { status: "complete", reviewedById: ada },
      { status: "complete", testedById: null },
    ]) {
      const res = await post(body)
      expect(res.status).toBe(400)
      expect(res.body.message).toBe(RULE)
    }
    const list = await owner.call("GET", `/api/projects/${project.id}/tasks`)
    expect(list.body.tasks).toHaveLength(0)

    const ok = await post({ status: "complete", reviewedById: ada, testedById: null })
    expect(ok.status).toBe(201)
    expect(await detail(ok.body.task.id)).toMatchObject({
      status: "complete",
      reviewedBy: { id: ada },
      testedBy: null,
    })
  })

  test("create rejects a reviewer or tester outside the workspace", async () => {
    const { t, owner, project } = await signoffSetup()
    await signIn(t.app, "stranger@example.com")
    const stranger = await userId(t, "stranger@example.com")
    for (const field of ["reviewedById", "testedById"]) {
      const res = await owner.call("POST", `/api/projects/${project.id}/tasks`, {
        title: "X",
        [field]: stranger,
      })
      expect(res.status).toBe(400)
      expect(res.body.message).toContain(field)
    }
  })

  test("detail leaves a key out when unanswered, shows null for nobody and the user otherwise", async () => {
    const { create, patch, detail, ada } = await signoffSetup()
    const task = await create()
    const fresh = await detail(task.id)
    expect("reviewedBy" in fresh).toBe(false)
    expect("testedBy" in fresh).toBe(false)

    await patch(task.id, { reviewedById: null })
    const half = await detail(task.id)
    expect(half.reviewedBy).toBeNull()
    expect("testedBy" in half).toBe(false)

    await patch(task.id, { testedById: ada })
    expect(await detail(task.id)).toMatchObject({
      reviewedBy: null,
      testedBy: { id: ada, name: "Ada", avatarUrl: null },
    })
  })

  test("both answers can be edited at any status, including after completion", async () => {
    const { create, patch, detail, ada, ownerId } = await signoffSetup()
    const task = await create({ title: "Edit me" })
    expect((await patch(task.id, { reviewedById: ada, testedById: ada })).status).toBe(200)
    await patch(task.id, { status: "complete" })

    expect((await patch(task.id, { reviewedById: ownerId })).status).toBe(200)
    expect((await patch(task.id, { testedById: null })).status).toBe(200)
    expect(await detail(task.id)).toMatchObject({
      status: "complete",
      reviewedBy: { id: ownerId },
      testedBy: null,
    })
    // An answer the request does not mention stays as it was.
    expect((await patch(task.id, { title: "Renamed" })).status).toBe(200)
    expect(await detail(task.id)).toMatchObject({ reviewedBy: { id: ownerId }, testedBy: null })
  })

  test("saving an already complete task as complete is not a move", async () => {
    const { t, create, patch } = await signoffSetup()
    const task = await create()
    await t.db.updateTable("tasks").set({ status: "complete" }).where("id", "=", task.id).execute()
    expect((await patch(task.id, { status: "complete", title: "Same column" })).status).toBe(200)
  })

  test("leaving complete and coming back keeps the recorded answers", async () => {
    const { create, patch, detail } = await signoffSetup()
    const task = await create()
    await patch(task.id, { status: "complete", ...nobody })
    expect((await patch(task.id, { status: "review" })).status).toBe(200)
    expect((await patch(task.id, { status: "complete" })).status).toBe(200)
    expect((await detail(task.id)).status).toBe("complete")
  })
})
