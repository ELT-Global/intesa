import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { generateKeyBetween } from "fractional-indexing"
import { CamelCasePlugin, Kysely, sql } from "kysely"
import { Migrator } from "kysely/migration"
import { createDb } from "../src/db"
import { bunSqliteDialect } from "../src/db/bun-sqlite"
import { migrations } from "../src/db/migrations"
import type { Database } from "../src/db/schema"
import { byBoardOrder } from "../src/tasks/order"

// Always SQLite: this builds a database at an old schema version.
describe("migration 0003", () => {
  test("sorts stored related links and drops reversed duplicates, leaving blocks alone", async () => {
    const db = new Kysely<Database>({
      dialect: bunSqliteDialect(":memory:"),
      plugins: [new CamelCasePlugin()],
    })
    const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } })
    expect((await migrator.migrateTo("0002_tag_name_unique")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 4,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    const task = (id: string, number: number) => ({
      id,
      workspaceId: "w",
      projectId: "p",
      number,
      title: id,
      status: "todo",
      createdBy: "u",
      createdAt: ts,
      updatedAt: ts,
    })
    await db
      .insertInto("tasks")
      // `tasks` has no position column at this schema version, which the types describe.
      .values([task("a", 1), task("b", 2), task("c", 3), task("d", 4)] as never)
      .execute()

    const edge = (id: string, source: string, target: string, type: "blocks" | "related") => ({
      id,
      sourceTaskId: source,
      targetTaskId: target,
      type,
      createdAt: ts,
    })
    await db
      .insertInto("taskRelationships")
      .values([
        edge("r1", "b", "a", "related"), // unsorted: must be swapped
        edge("r2", "c", "d", "related"), // already sorted
        edge("r3", "d", "c", "related"), // reversed duplicate of r2: removed
        edge("k1", "d", "a", "blocks"), // blocks keep their direction
      ])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const rows = await db
      .selectFrom("taskRelationships")
      .select(["id", "sourceTaskId", "targetTaskId", "type"])
      .orderBy("id")
      .execute()
    expect(rows).toEqual([
      { id: "k1", sourceTaskId: "d", targetTaskId: "a", type: "blocks" },
      { id: "r1", sourceTaskId: "a", targetTaskId: "b", type: "related" },
      { id: "r2", sourceTaskId: "c", targetTaskId: "d", type: "related" },
    ])
    await db.destroy()
  })
})

describe("name uniqueness migrations over existing data", () => {
  test("case-insensitive duplicate tag and field names are renamed deterministically", async () => {
    const db = new Kysely<Database>({
      dialect: bunSqliteDialect(":memory:"),
      plugins: [new CamelCasePlugin()],
    })
    const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } })
    expect((await migrator.migrateTo("0001_initial")).error).toBeUndefined()

    const ts = (n: number) => `2026-01-01T00:00:0${n}.000Z`
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts(0),
        updatedAt: ts(0),
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values([
        { id: "w1", name: "W1", slug: "w1", createdAt: ts(0), updatedAt: ts(0) },
        { id: "w2", name: "W2", slug: "w2", createdAt: ts(0), updatedAt: ts(0) },
      ])
      .execute()
    const tag = (id: string, workspaceId: string, name: string, n: number) => ({
      id,
      workspaceId,
      name,
      color: "blue",
      createdAt: ts(n),
    })
    await db
      .insertInto("tags")
      .values([
        tag("t1", "w1", "Bug", 1),
        tag("t2", "w1", "bug", 2), // duplicate of t1 -> "bug (2)"
        tag("t3", "w1", "BUG", 3), // -> "BUG (2)" is taken? no: "bug (2)" is, so "BUG (3)"
        tag("t4", "w2", "bug", 1), // other workspace: untouched
      ])
      .execute()

    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w1",
        name: "P",
        key: "PP",
        taskCounter: 0,
        createdAt: ts(0),
        updatedAt: ts(0),
      })
      .execute()
    const field = (id: string, name: string, n: number) => ({
      id,
      projectId: "p",
      name,
      type: "text",
      required: 0,
      position: n,
      createdAt: ts(n),
    })
    await db
      .insertInto("customFieldDefinitions")
      .values([field("f1", "Estimate", 1), field("f2", "ESTIMATE", 2), field("f3", "Other", 3)])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const tags = await db.selectFrom("tags").select(["id", "name"]).orderBy("id").execute()
    expect(tags).toEqual([
      { id: "t1", name: "Bug" },
      { id: "t2", name: "bug (2)" },
      { id: "t3", name: "BUG (3)" },
      { id: "t4", name: "bug" },
    ])
    const fields = await db
      .selectFrom("customFieldDefinitions")
      .select(["id", "name"])
      .orderBy("id")
      .execute()
    expect(fields).toEqual([
      { id: "f1", name: "Estimate" },
      { id: "f2", name: "ESTIMATE (2)" },
      { id: "f3", name: "Other" },
    ])
    await db.destroy()
  })
})

// The same scenario runs on SQLite (always) and Postgres (when TEST_DATABASE_URL is set), since
// production runs both and the migration is the one place their behaviour could diverge.
const pgUrl = process.env.TEST_DATABASE_URL
const usePg = Boolean(pgUrl && /^postgres(ql)?:\/\//.test(pgUrl))
const PG_SCHEMA = "intesa_migration_test"

type Target = { db: Kysely<Database>; migrator: Migrator; close: () => Promise<void> }

async function sqliteTarget(): Promise<Target> {
  const db = new Kysely<Database>({
    dialect: bunSqliteDialect(":memory:"),
    plugins: [new CamelCasePlugin()],
  })
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } })
  return { db, migrator, close: () => db.destroy() }
}

async function pgTarget(url: string): Promise<Target> {
  const admin = await createDb(url)
  await sql`drop schema if exists ${sql.id(PG_SCHEMA)} cascade`.execute(admin)
  await sql`create schema ${sql.id(PG_SCHEMA)}`.execute(admin)
  await admin.destroy()
  const scoped = new URL(url)
  scoped.searchParams.set("options", `-c search_path=${PG_SCHEMA}`)
  const db = await createDb(scoped.toString())
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => migrations },
    migrationTableSchema: PG_SCHEMA,
  })
  return { db, migrator, close: () => db.destroy() }
}

const targets: [string, () => Promise<Target>][] = [["SQLite", sqliteTarget]]
if (usePg && pgUrl) targets.push(["Postgres", () => pgTarget(pgUrl)])

describe.each(targets)("migration 0004 (task position) on %s", (_name, open) => {
  test("gives every task a key that keeps the order it was shown in", async () => {
    const { db, migrator, close } = await open()
    expect(
      (await migrator.migrateTo("0003_custom_field_names_related_order")).error,
    ).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values(
        ["p1", "p2"].map((id) => ({
          id,
          workspaceId: "w",
          name: id,
          key: id.toUpperCase(),
          taskCounter: 0,
          createdAt: ts,
          updatedAt: ts,
        })),
      )
      .execute()

    // Inserted out of order on purpose; the board showed highest number first.
    const rows: {
      id: string
      projectId: string
      number: number
      status: string
      parent?: string
    }[] = [
      { id: "a3", projectId: "p1", number: 3, status: "todo" },
      { id: "a1", projectId: "p1", number: 1, status: "todo" },
      { id: "a5", projectId: "p1", number: 5, status: "todo" },
      { id: "a2", projectId: "p1", number: 2, status: "review" },
      { id: "a4", projectId: "p1", number: 4, status: "todo" },
      { id: "a6", projectId: "p1", number: 6, status: "todo", parent: "a5" },
      { id: "a7", projectId: "p1", number: 7, status: "todo", parent: "a5" },
      { id: "b1", projectId: "p2", number: 1, status: "todo" },
      { id: "b2", projectId: "p2", number: 2, status: "todo" },
    ]
    await db
      .insertInto("tasks")
      .values(
        rows
          .toSorted((x, y) => (x.id < y.id ? 1 : -1))
          .map((r) => ({
            id: r.id,
            workspaceId: "w",
            projectId: r.projectId,
            parentTaskId: r.parent ?? null,
            number: r.number,
            title: r.id,
            status: r.status,
            createdBy: "u",
            createdAt: ts,
            updatedAt: ts,
          })) as never,
      )
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const tasks = await db
      .selectFrom("tasks")
      .select(["id", "projectId", "status", "parentTaskId", "number", "position"])
      .execute()
    const order = (projectId: string, status: string, parent: string | null) =>
      tasks
        .filter(
          (t) => t.projectId === projectId && t.status === status && t.parentTaskId === parent,
        )
        .sort(byBoardOrder)
        .map((t) => t.id)
    expect(order("p1", "todo", null)).toEqual(["a5", "a4", "a3", "a1"])
    expect(order("p1", "review", null)).toEqual(["a2"])
    expect(order("p1", "todo", "a5")).toEqual(["a7", "a6"])
    expect(order("p2", "todo", null)).toEqual(["b2", "b1"])

    // Keys are real fractional indexes (a new key fits after each) and unique per column.
    for (const t of tasks) expect(() => generateKeyBetween(t.position, null)).not.toThrow()
    const columns = new Map<string, string[]>()
    for (const t of tasks) {
      const scope = [t.projectId, t.status, t.parentTaskId].join("/")
      columns.set(scope, [...(columns.get(scope) ?? []), t.position])
    }
    for (const keys of columns.values()) expect(new Set(keys).size).toBe(keys.length)

    // Migrating again is a no-op.
    expect((await migrator.migrateToLatest()).error).toBeUndefined()
    await close()
  })

  test("an empty database migrates", async () => {
    const { migrator, close } = await open()
    expect((await migrator.migrateToLatest()).error).toBeUndefined()
    await close()
  })
})

describe.each(targets)("migration 0007 (task assignments) on %s", (_name, open) => {
  test("opens one interval per current assignee, starting when the task was created", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0006_api_tokens_device_auth")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values(
        ["u1", "u2", "u3"].map((id) => ({
          id,
          name: id,
          email: `${id}@x.com`,
          totpEnabled: 0,
          createdAt: ts,
          updatedAt: ts,
        })),
      )
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 3,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    const created = { a: "2026-02-01T09:00:00.000Z", b: "2026-03-01T09:00:00.000Z", c: ts }
    await db
      .insertInto("tasks")
      .values(
        Object.entries(created).map(([id, createdAt], i) => ({
          id,
          workspaceId: "w",
          projectId: "p",
          number: i + 1,
          title: id,
          status: "todo",
          position: `a${i}`,
          createdBy: "u1",
          createdAt,
          updatedAt: "2026-04-01T00:00:00.000Z",
        })),
      )
      .execute()
    await db
      .insertInto("taskAssignees")
      .values([
        { taskId: "a", userId: "u1" },
        { taskId: "a", userId: "u2" },
        { taskId: "b", userId: "u3" },
      ])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const rows = await db
      .selectFrom("taskAssignments")
      .selectAll()
      .orderBy("taskId")
      .orderBy("userId")
      .execute()
    expect(rows.map(({ id: _id, ...r }) => r)).toEqual([
      { taskId: "a", userId: "u1", assignedAt: created.a, unassignedAt: null },
      { taskId: "a", userId: "u2", assignedAt: created.a, unassignedAt: null },
      { taskId: "b", userId: "u3", assignedAt: created.b, unassignedAt: null },
    ])
    expect(new Set(rows.map((r) => r.id)).size).toBe(3)

    // Deleting a task takes its intervals with it.
    await db.deleteFrom("tasks").where("id", "=", "a").execute()
    expect(await db.selectFrom("taskAssignments").select("taskId").execute()).toEqual([
      { taskId: "b" },
    ])
    await close()
  })
})

describe.each(targets)("migration 0008 (review and test) on %s", (_name, open) => {
  test("existing tasks become answered with nobody, new ones start unanswered", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0007_task_assignments")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values(
        ["u1", "u2"].map((id) => ({
          id,
          name: id,
          email: `${id}@x.com`,
          totpEnabled: 0,
          createdAt: ts,
          updatedAt: ts,
        })),
      )
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 2,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    const task = (id: string, number: number, status: string) => ({
      id,
      workspaceId: "w",
      projectId: "p",
      number,
      title: id,
      status,
      position: `a${number}`,
      createdBy: "u1",
      createdAt: ts,
      updatedAt: ts,
    })
    // `tasks` lacks the new columns at this schema version, which the types already include.
    await db
      .insertInto("tasks")
      .values([task("old1", 1, "todo"), task("old2", 2, "complete")] as never)
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const columns = ["id", "reviewedBy", "reviewedBySet", "testedBy", "testedBySet"] as const
    expect(await db.selectFrom("tasks").select(columns).orderBy("id").execute()).toEqual([
      { id: "old1", reviewedBy: null, reviewedBySet: 1, testedBy: null, testedBySet: 1 },
      { id: "old2", reviewedBy: null, reviewedBySet: 1, testedBy: null, testedBySet: 1 },
    ])

    // A task written afterwards without answers is unanswered, and answers can name a user.
    // Separate inserts: a multi-row insert would fill the missing columns with explicit NULLs.
    await db
      .insertInto("tasks")
      .values(task("new", 3, "todo"))
      .execute()
    await db
      .insertInto("tasks")
      .values({ ...task("checked", 4, "todo"), reviewedBy: "u2", reviewedBySet: 1 })
      .execute()
    expect(
      await db
        .selectFrom("tasks")
        .select(columns)
        .where("id", "in", ["new", "checked"])
        .orderBy("id")
        .execute(),
    ).toEqual([
      { id: "checked", reviewedBy: "u2", reviewedBySet: 1, testedBy: null, testedBySet: 0 },
      { id: "new", reviewedBy: null, reviewedBySet: 0, testedBy: null, testedBySet: 0 },
    ])

    // Deleting the user turns their answer into "nobody", not into "unanswered".
    await db.deleteFrom("users").where("id", "=", "u2").execute()
    expect(
      await db.selectFrom("tasks").select(columns).where("id", "=", "checked").execute(),
    ).toEqual([
      { id: "checked", reviewedBy: null, reviewedBySet: 1, testedBy: null, testedBySet: 0 },
    ])
    await close()
  })
})

describe.each(targets)("migration 0012 (content-addressed artifacts) on %s", (_name, open) => {
  test("stores each distinct file once and deletes it with its last artifact", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0011_github_code_location")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 2,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    for (const [id, number] of [
      ["t1", 1],
      ["t2", 2],
    ] as const)
      await db
        .insertInto("tasks")
        .values({
          id,
          workspaceId: "w",
          projectId: "p",
          number,
          title: id,
          status: "todo",
          position: `a${number}`,
          createdBy: "u",
          createdAt: ts,
          updatedAt: ts,
        })
        .execute()
    const artifact = (id: string, taskId: string, text: string) => ({
      id,
      taskId,
      name: `${id}.md`,
      mimeType: "text/markdown",
      size: text.length,
      content: Buffer.from(text),
      createdAt: ts,
      updatedAt: ts,
    })
    // `artifacts` still holds its bytes at this schema version, which the types no longer show.
    await db
      .insertInto("artifacts")
      .values([
        artifact("a1", "t1", "same"),
        artifact("a2", "t2", "same"),
        artifact("a3", "t1", "other"),
      ] as never)
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    const blobs = async () =>
      (
        await db.selectFrom("blobs").select(["hash", "size", "content"]).orderBy("hash").execute()
      ).map((b) => ({ ...b, content: Buffer.from(b.content).toString() }))
    expect(await blobs()).toEqual(
      [
        { hash: sha("same"), size: 4, content: "same" },
        { hash: sha("other"), size: 5, content: "other" },
      ].sort((a, b) => (a.hash < b.hash ? -1 : 1)),
    )
    expect(
      await db.selectFrom("artifacts").select(["id", "taskId", "blobHash"]).orderBy("id").execute(),
    ).toEqual([
      { id: "a1", taskId: "t1", blobHash: sha("same") },
      { id: "a2", taskId: "t2", blobHash: sha("same") },
      { id: "a3", taskId: "t1", blobHash: sha("other") },
    ])

    // A task's cascade releases its handles; a blob stays while another artifact holds it.
    await db.deleteFrom("tasks").where("id", "=", "t2").execute()
    expect(await blobs()).toHaveLength(2)
    await db
      .updateTable("artifacts")
      .set({ blobHash: sha("other") })
      .where("id", "=", "a1")
      .execute()
    expect((await blobs()).map((b) => b.content)).toEqual(["other"])
    await db.deleteFrom("tasks").where("id", "=", "t1").execute()
    expect(await blobs()).toEqual([])
    await close()
  })
})

describe.each(targets)("migration 0013 (bugs) on %s", (_name, open) => {
  test("a blob lives while an artifact or a bug image holds it, and a bug goes with its last task", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0012_content_addressed_artifacts")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    // `projects` has no bug counter at this schema version, which the types already include.
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 2,
        createdAt: ts,
        updatedAt: ts,
      } as never)
      .execute()
    for (const [id, number] of [
      ["t1", 1],
      ["t2", 2],
    ] as const)
      await db
        .insertInto("tasks")
        .values({
          id,
          workspaceId: "w",
          projectId: "p",
          number,
          title: id,
          status: "todo",
          position: `a${number}`,
          createdBy: "u",
          createdAt: ts,
          updatedAt: ts,
        })
        .execute()
    const shot = Buffer.from("screenshot")
    const hash = createHash("sha256").update(shot).digest("hex")
    await db.insertInto("blobs").values({ hash, size: shot.length, content: shot }).execute()
    const handle = { name: "shot.png", mimeType: "image/png", size: shot.length, blobHash: hash }
    await db
      .insertInto("artifacts")
      .values({ id: "a1", taskId: "t1", ...handle, createdAt: ts, updatedAt: ts })
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    expect(await db.selectFrom("projects").select("bugCounter").execute()).toEqual([
      { bugCounter: 0 },
    ])
    await db
      .insertInto("bugs")
      .values({
        id: "b",
        projectId: "p",
        number: 1,
        title: "Broken",
        body: null,
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("bugTasks")
      .values([
        { taskId: "t1", bugId: "b", createdAt: ts },
        { taskId: "t2", bugId: "b", createdAt: ts },
      ])
      .execute()
    await db
      .insertInto("bugImages")
      .values({ id: "i1", bugId: "b", ...handle, createdAt: ts })
      .execute()
    const blobs = () => db.selectFrom("blobs").select("hash").execute()

    // The artifact goes with its task; the bug image still holds the blob.
    await db.deleteFrom("tasks").where("id", "=", "t1").execute()
    expect(await db.selectFrom("artifacts").select("id").execute()).toEqual([])
    expect(await blobs()).toEqual([{ hash }])
    expect(await db.selectFrom("bugs").select("id").execute()).toEqual([{ id: "b" }])

    // The bug's last task takes the bug with it, and its image handle releases the blob.
    await db.deleteFrom("tasks").where("id", "=", "t2").execute()
    expect(await db.selectFrom("bugs").select("id").execute()).toEqual([])
    expect(await db.selectFrom("bugImages").select("id").execute()).toEqual([])
    expect(await blobs()).toEqual([])

    // The other way round: a bug image released first leaves the artifact's blob alone.
    await db.insertInto("blobs").values({ hash, size: shot.length, content: shot }).execute()
    await db
      .insertInto("tasks")
      .values({
        id: "t3",
        workspaceId: "w",
        projectId: "p",
        number: 3,
        title: "t3",
        status: "todo",
        position: "a3",
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("artifacts")
      .values({ id: "a3", taskId: "t3", ...handle, createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("bugs")
      .values({
        id: "b2",
        projectId: "p",
        number: 2,
        title: "Again",
        body: null,
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db.insertInto("bugTasks").values({ taskId: "t3", bugId: "b2", createdAt: ts }).execute()
    await db
      .insertInto("bugImages")
      .values({ id: "i3", bugId: "b2", ...handle, createdAt: ts })
      .execute()
    await db.deleteFrom("bugImages").where("id", "=", "i3").execute()
    expect(await blobs()).toEqual([{ hash }])
    await db.deleteFrom("artifacts").where("id", "=", "a3").execute()
    expect(await blobs()).toEqual([])
    await close()
  })
})

describe.each(targets)("migration 0014 (bug own description) on %s", (_name, open) => {
  test("empties the descriptions bugs only mirrored, keeps edited ones, and drops the columns", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0013_bugs")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 2,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    for (const [id, number] of [
      ["t1", 1],
      ["t2", 2],
    ] as const)
      await db
        .insertInto("tasks")
        .values({
          id,
          workspaceId: "w",
          projectId: "p",
          number,
          title: id,
          status: "todo",
          position: `a${number}`,
          createdBy: "u",
          createdAt: ts,
          updatedAt: ts,
        })
        .execute()
    const blob = (text: string) => {
      const content = Buffer.from(text)
      return {
        hash: createHash("sha256").update(content).digest("hex"),
        size: content.length,
        content,
      }
    }
    const mirrored = blob("mirrored")
    const own = blob("own")
    await db.insertInto("blobs").values([mirrored, own]).execute()
    // At this schema version bugs still have `source_task_id` and `edited_at`.
    const bug = (id: string, taskId: string, editedAt: string | null) =>
      ({
        id,
        projectId: "p",
        number: id === "b1" ? 1 : 2,
        title: id,
        body: `![shot](/api/bugs/${id}/images/i${id})`,
        sourceTaskId: taskId,
        editedAt,
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      }) as never
    await db
      .insertInto("bugs")
      .values([bug("b1", "t1", null), bug("b2", "t2", ts)])
      .execute()
    await db
      .insertInto("bugTasks")
      .values([
        { taskId: "t1", bugId: "b1", createdAt: ts },
        { taskId: "t2", bugId: "b2", createdAt: ts },
      ])
      .execute()
    const image = (bugId: string, hash: string) => ({
      id: `i${bugId}`,
      bugId,
      name: "shot.png",
      mimeType: "image/png",
      size: 3,
      blobHash: hash,
      createdAt: ts,
    })
    await db
      .insertInto("bugImages")
      .values([image("b1", mirrored.hash), image("b2", own.hash)])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    expect(await db.selectFrom("bugs").selectAll().orderBy("id").execute()).toEqual([
      {
        id: "b1",
        projectId: "p",
        number: 1,
        title: "b1",
        body: null,
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: "b2",
        projectId: "p",
        number: 2,
        title: "b2",
        body: "![shot](/api/bugs/b2/images/ib2)",
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      },
    ])
    expect(await db.selectFrom("bugImages").select("id").execute()).toEqual([{ id: "ib2" }])
    expect(await db.selectFrom("blobs").select("hash").execute()).toEqual([{ hash: own.hash }])
    await close()
  })
})

describe.each(targets)("migration 0015 (backfill bugs) on %s", (_name, open) => {
  test("opens a bug for each task tagged bug before bugs existed, numbered per project", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0014_bug_own_description")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    for (const [id, key] of [
      ["p1", "ONE"],
      ["p2", "TWO"],
    ] as const)
      await db
        .insertInto("projects")
        .values({
          id,
          workspaceId: "w",
          name: id,
          key,
          taskCounter: 9,
          createdAt: ts,
          updatedAt: ts,
        })
        .execute()
    const task = (id: string, projectId: string, number: number) => ({
      id,
      workspaceId: "w",
      projectId,
      number,
      title: `Title ${id}`,
      body: `Body ${id}`,
      status: "todo",
      position: `a${number}`,
      createdBy: "u",
      createdAt: `2026-01-0${number}T00:00:00.000Z`,
      updatedAt: ts,
    })
    await db
      .insertInto("tasks")
      .values([
        task("t2", "p1", 2),
        task("t1", "p1", 1),
        task("t3", "p2", 3),
        task("plain", "p1", 4),
      ])
      .execute()
    await db
      .insertInto("tags")
      .values([
        { id: "bug", workspaceId: "w", name: "Bug", color: "orange", createdAt: ts },
        { id: "ui", workspaceId: "w", name: "ui", color: "blue", createdAt: ts },
      ])
      .execute()
    await db
      .insertInto("taskTags")
      .values([
        { taskId: "t1", tagId: "bug" },
        { taskId: "t2", tagId: "bug" },
        { taskId: "t3", tagId: "bug" },
        { taskId: "plain", tagId: "ui" },
      ])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const bugs = await db
      .selectFrom("bugs")
      .innerJoin("bugTasks", "bugTasks.bugId", "bugs.id")
      .select([
        "bugs.projectId",
        "bugs.number",
        "bugs.title",
        "bugs.body",
        "bugs.createdAt",
        "bugTasks.taskId",
      ])
      .orderBy("bugs.projectId")
      .orderBy("bugs.number")
      .execute()
    expect(bugs).toEqual([
      {
        projectId: "p1",
        number: 1,
        title: "Title t1",
        body: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        taskId: "t1",
      },
      {
        projectId: "p1",
        number: 2,
        title: "Title t2",
        body: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        taskId: "t2",
      },
      {
        projectId: "p2",
        number: 1,
        title: "Title t3",
        body: null,
        createdAt: "2026-01-03T00:00:00.000Z",
        taskId: "t3",
      },
    ])
    expect(
      await db.selectFrom("projects").select(["id", "bugCounter"]).orderBy("id").execute(),
    ).toEqual([
      { id: "p1", bugCounter: 2 },
      { id: "p2", bugCounter: 1 },
    ])
    await close()
  })
})

describe.each(targets)("migration 0016 (commit fingerprints) on %s", (_name, open) => {
  test("keeps existing links as they were, and adds the fingerprint tables and who marked a release", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0015_backfill_bugs")).error).toBeUndefined()

    const ts = "2026-01-01T00:00:00.000Z"
    for (const id of ["u", "marker"])
      await db
        .insertInto("users")
        .values({
          id,
          name: id,
          email: `${id}@x.com`,
          totpEnabled: 0,
          createdAt: ts,
          updatedAt: ts,
        })
        .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w1", createdAt: ts, updatedAt: ts })
      .execute()
    await db
      .insertInto("projects")
      .values({
        id: "p",
        workspaceId: "w",
        name: "P",
        key: "PP",
        taskCounter: 1,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("tasks")
      .values({
        id: "t",
        workspaceId: "w",
        projectId: "p",
        number: 1,
        title: "t",
        status: "review",
        position: "a1",
        createdBy: "u",
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    const link = (id: string, number: number, releasedTo: string | null) => ({
      id,
      taskId: "t",
      repo: "acme/web",
      number,
      url: `https://github.com/acme/web/pull/${number}`,
      title: null,
      author: null,
      state: "merged" as const,
      baseBranch: "qa",
      githubUpdatedAt: ts,
      source: "auto" as const,
      linkedBy: null,
      releasedTo,
      createdAt: ts,
      updatedAt: ts,
    })
    await db
      .insertInto("taskPullRequests")
      .values([link("l1", 1, "main"), link("l2", 2, null)])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()
    const links = await db
      .selectFrom("taskPullRequests")
      .select(["id", "releasedTo", "releasedBy"])
      .orderBy("id")
      .execute()
    expect(links).toEqual([
      { id: "l1", releasedTo: "main", releasedBy: null },
      { id: "l2", releasedTo: null, releasedBy: null },
    ])

    await db
      .insertInto("pullRequestCommits")
      .values({ workspaceId: "w", repo: "acme/web", number: 2, fingerprint: "f1" })
      .execute()
    await db
      .insertInto("productionCommits")
      .values({ workspaceId: "w", repo: "acme/web", fingerprint: "f1", createdAt: ts })
      .execute()
    expect(await db.selectFrom("pullRequestCommits").select("squash").execute()).toEqual([
      { squash: 0 },
    ])
    // A fingerprint is kept once per PR and once per repository.
    await expect(
      db
        .insertInto("productionCommits")
        .values({ workspaceId: "w", repo: "acme/web", fingerprint: "f1", createdAt: ts })
        .execute(),
    ).rejects.toThrow()

    // Whoever marked a release can leave; the mark stays.
    await db
      .updateTable("taskPullRequests")
      .set({ releasedTo: "main", releasedBy: "marker" })
      .where("id", "=", "l2")
      .execute()
    await db.deleteFrom("users").where("id", "=", "marker").execute()
    expect(
      await db
        .selectFrom("taskPullRequests")
        .select(["releasedTo", "releasedBy"])
        .where("id", "=", "l2")
        .executeTakeFirst(),
    ).toEqual({ releasedTo: "main", releasedBy: null })
    await close()
  })
})

describe.each(targets)("migration 0017 (user avatars) on %s", (_name, open) => {
  test("keeps existing pictures as the Google picture to fall back to", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0016_github_commit_fingerprints")).error).toBeUndefined()
    const ts = "2026-01-01T00:00:00.000Z"
    const user = { totpEnabled: 0, createdAt: ts, updatedAt: ts }
    await db
      .insertInto("users")
      .values([
        { ...user, id: "g", name: "G", email: "g@x.com", avatarUrl: "https://lh3/a" },
        { ...user, id: "n", name: "N", email: "n@x.com" },
      ])
      .execute()

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    expect(
      await db
        .selectFrom("users")
        .select(["id", "avatarUrl", "googleAvatarUrl"])
        .where("id", "in", ["g", "n"])
        .orderBy("id")
        .execute(),
    ).toEqual([
      { id: "g", avatarUrl: "https://lh3/a", googleAvatarUrl: "https://lh3/a" },
      { id: "n", avatarUrl: null, googleAvatarUrl: null },
    ])
    const content = new Uint8Array([137, 80, 78, 71, 0, 255])
    await db
      .insertInto("userAvatars")
      .values({ userId: "g", mimeType: "image/png", size: 6, content, updatedAt: ts })
      .execute()
    const row = await db.selectFrom("userAvatars").select("content").executeTakeFirstOrThrow()
    expect(new Uint8Array(row.content)).toEqual(content)
    // An avatar goes with its user.
    await db.deleteFrom("users").where("id", "=", "g").execute()
    expect(await db.selectFrom("userAvatars").selectAll().execute()).toEqual([])
    await close()
  })
})

describe.each(targets)("migration 0019 (resume share links) on %s", (_name, open) => {
  test("gives every existing resume its own share token", async () => {
    const { db, migrator, close } = await open()
    expect((await migrator.migrateTo("0018_interviews")).error).toBeUndefined()
    const ts = "2026-01-01T00:00:00.000Z"
    await db
      .insertInto("users")
      .values({
        id: "u",
        name: "U",
        email: "u@x.com",
        totpEnabled: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .execute()
    await db
      .insertInto("workspaces")
      .values({ id: "w", name: "W", slug: "w", createdAt: ts, updatedAt: ts })
      .execute()
    const interview = {
      workspaceId: "w",
      kind: "technical" as const,
      candidateName: "C",
      candidateEmail: "c@x.com",
      position: "Engineer",
      interviewerId: "u",
      heldAt: ts,
      durationMinutes: 30,
      theoryScore: 3,
      practicalScore: 3,
      communicationScore: 3,
      createdBy: "u",
      createdAt: ts,
      updatedAt: ts,
    }
    await db
      .insertInto("interviews")
      .values([
        { ...interview, id: "a" },
        { ...interview, id: "b" },
      ])
      .execute()
    const resume = {
      mimeType: "application/pdf",
      size: 1,
      content: new Uint8Array([37]),
      updatedAt: ts,
    }
    // Inserted as the table was before the column existed.
    for (const interviewId of ["a", "b"]) {
      await sql`insert into interview_resumes (interview_id, name, mime_type, size, content, updated_at)
        values (${interviewId}, 'cv.pdf', ${resume.mimeType}, ${resume.size}, ${resume.content}, ${ts})`.execute(
        db,
      )
    }

    expect((await migrator.migrateToLatest()).error).toBeUndefined()

    const tokens = (
      await db.selectFrom("interviewResumes").select("shareToken").orderBy("interviewId").execute()
    ).map((r) => r.shareToken)
    expect(tokens).toHaveLength(2)
    for (const token of tokens) expect(token).toMatch(/^[\w-]{32}$/)
    expect(tokens[0]).not.toBe(tokens[1])
    await close()
  })
})
