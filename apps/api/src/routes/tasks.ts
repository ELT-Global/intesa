import { Hono } from "hono"
import { z } from "zod"
import { type AppEnv, requireUser } from "../auth/middleware"
import { inTransaction } from "../db"
import type { Deps } from "../deps"
import { taskPullRequestImages } from "../github/images"
import { linkPullRequest, resolvePullRequest, unlinkPullRequest } from "../github/links"
import { markReleased, RELEASE_CHECK_MS, releaseIfArrived } from "../github/releases"
import { validate } from "../lib/validate"
import { taskAssignedNotification } from "../push/notifications"
import { promoteSubtask } from "../tasks/promote"
import { addRelationship, removeRelationship } from "../tasks/relationships"
import { patchTaskBody, RELATION_TYPES } from "../tasks/schemas"
import {
  listHistory,
  loadTaskDetail,
  loadTaskSummaries,
  requireTask,
  updateTask,
} from "../tasks/service"
import { artifactRoutes } from "./artifacts"

const relationBody = z.object({ type: z.enum(RELATION_TYPES), taskId: z.string().min(1) })
// Turning a subtask into a top-level task (ADR 0033): who it is assigned to, as a full set
// like a PATCH ([] for nobody).
const promoteBody = z.object({ assigneeIds: z.array(z.string().min(1)).max(100) })

export function taskRoutes({ db, push }: Deps) {
  return (
    new Hono<AppEnv>()
      .use(requireUser(db))
      .get("/:taskId", async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        return c.json({ task: await loadTaskDetail(db, task.id) })
      })
      .patch("/:taskId", validate("json", patchTaskBody), async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        const patch = c.req.valid("json")
        // GitHub is asked before the transaction, so a slow answer never holds the database.
        const pr = patch.pullRequest
          ? await resolvePullRequest(db, task.workspaceId, patch.pullRequest)
          : undefined
        const assigned = await inTransaction(db, async (trx) => {
          const assigned = await updateTask(trx, c.var.user.id, task, patch)
          // Before linking, so unlinking a PR and linking it again leaves it linked.
          if (patch.unlinkPullRequestId) {
            await unlinkPullRequest(trx, task.id, patch.unlinkPullRequestId)
          }
          if (pr) await linkPullRequest(trx, task, pr, "manual", c.var.user.id)
          if (patch.released) await markReleased(trx, task, c.var.user.id)
          return assigned
        })
        push.later(() => taskAssignedNotification(db, task.id, assigned, c.var.user.id))
        // A PR linked after it merged may have reached the production branch already.
        if (pr?.details?.state === "merged") {
          await releaseIfArrived(db, task.workspaceId, pr, AbortSignal.timeout(RELEASE_CHECK_MS))
        }
        const [summary] = await loadTaskSummaries(db, [task.id])
        return c.json({ task: summary as NonNullable<typeof summary> })
      })
      .delete("/:taskId", async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        await db.deleteFrom("tasks").where("id", "=", task.id).execute()
        return c.body(null, 204)
      })
      .post("/:taskId/promote", validate("json", promoteBody), async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        const { assigneeIds } = c.req.valid("json")
        const assigned = await promoteSubtask(db, c.var.user.id, task, assigneeIds)
        push.later(() => taskAssignedNotification(db, task.id, assigned, c.var.user.id))
        return c.json({ task: await loadTaskDetail(db, task.id) })
      })
      .post("/:taskId/relationships", validate("json", relationBody), async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        const { type, taskId } = c.req.valid("json")
        await addRelationship(db, task, type, taskId)
        return c.json({ task: await loadTaskDetail(db, task.id) }, 201)
      })
      .delete(
        "/:taskId/relationships/:otherTaskId",
        validate("query", z.object({ type: z.enum(RELATION_TYPES) })),
        async (c) => {
          const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
          await removeRelationship(db, task, c.req.valid("query").type, c.req.param("otherTaskId"))
          return c.json({ task: await loadTaskDetail(db, task.id) })
        },
      )
      .delete("/:taskId/pull-requests/:pullRequestId", async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        await inTransaction(db, (trx) =>
          unlinkPullRequest(trx, task.id, c.req.param("pullRequestId")),
        )
        return c.json({ task: await loadTaskDetail(db, task.id) })
      })
      // Screenshots in the linked PRs' descriptions, shown with the task instead of uploaded again.
      .get("/:taskId/pull-requests/images", async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        const images = await taskPullRequestImages(db, task)
        return c.json({ images })
      })
      .get("/:taskId/history", async (c) => {
        const { task } = await requireTask(db, c.var.user.id, c.req.param("taskId"))
        return c.json({ history: await listHistory(db, task.id) })
      })
      .route("/", artifactRoutes({ db }))
  )
}
