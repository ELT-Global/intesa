import { Hono } from "hono"
import { fileResponse, readFile, uploadLimit } from "../artifacts/files"
import { type AppEnv, requireUser } from "../auth/middleware"
import { now } from "../db"
import type { Deps } from "../deps"
import { createInterviewBody, patchInterviewBody } from "../interviews/schemas"
import {
  createInterview,
  listInterviews,
  loadInterview,
  requireInterview,
  setResume,
  updateInterview,
} from "../interviews/service"
import { ApiError } from "../lib/errors"
import { validate } from "../lib/validate"
import { requireMembership } from "../workspaces/membership"

// Resumes are documents: PDF, Word or OpenDocument text, checked by their bytes on upload.
const RESUME_FORMATS = {
  accepts: (mime: string) =>
    mime === "application/pdf" ||
    mime === "application/msword" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mime === "application/vnd.oasis.opendocument.text",
  message: "Resumes must be PDF, Word (.doc, .docx) or OpenDocument text (.odt) files.",
}

export function workspaceInterviewRoutes({ db }: Deps) {
  return new Hono<AppEnv>()
    .use(requireUser(db))
    .get("/:workspaceId/interviews", async (c) => {
      const workspaceId = c.req.param("workspaceId")
      await requireMembership(db, c.var.user.id, workspaceId)
      return c.json({ interviews: await listInterviews(db, workspaceId) })
    })
    .post("/:workspaceId/interviews", validate("json", createInterviewBody), async (c) => {
      const workspaceId = c.req.param("workspaceId")
      await requireMembership(db, c.var.user.id, workspaceId)
      const id = await createInterview(db, c.var.user.id, workspaceId, c.req.valid("json"))
      return c.json({ interview: await loadInterview(db, id) }, 201)
    })
}

export function interviewRoutes({ db }: Deps) {
  return new Hono<AppEnv>()
    .use(requireUser(db))
    .get("/:interviewId", async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      return c.json({ interview: await loadInterview(db, interview.id) })
    })
    .patch("/:interviewId", validate("json", patchInterviewBody), async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      await updateInterview(db, interview, c.req.valid("json"))
      return c.json({ interview: await loadInterview(db, interview.id) })
    })
    .delete("/:interviewId", async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      await db.deleteFrom("interviews").where("id", "=", interview.id).execute()
      return c.body(null, 204)
    })
    .put("/:interviewId/resume", uploadLimit, async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      await setResume(db, interview.id, await readFile(c.req.raw, RESUME_FORMATS))
      return c.json({ interview: await loadInterview(db, interview.id) })
    })
    .get("/:interviewId/resume", async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      const resume = await db
        .selectFrom("interviewResumes")
        .select(["name", "mimeType", "size", "content"])
        .where("interviewId", "=", interview.id)
        .executeTakeFirst()
      if (!resume) throw new ApiError("NOT_FOUND", "This interview has no resume")
      return fileResponse(resume)
    })
    .delete("/:interviewId/resume", async (c) => {
      const interview = await requireInterview(db, c.var.user.id, c.req.param("interviewId"))
      const deleted = await db
        .deleteFrom("interviewResumes")
        .where("interviewId", "=", interview.id)
        .executeTakeFirst()
      if (Number(deleted.numDeletedRows) === 0)
        throw new ApiError("NOT_FOUND", "This interview has no resume")
      await db
        .updateTable("interviews")
        .set({ updatedAt: now() })
        .where("id", "=", interview.id)
        .execute()
      return c.json({ interview: await loadInterview(db, interview.id) })
    })
}
