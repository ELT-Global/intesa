import { chatAttachmentType } from "@intesa/api/schemas"
import { RotateCw, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { errorMessage } from "@/components/page"
import { ApiError } from "@/lib/api"
import { type ChatAttachment, chatApi } from "@/lib/chat/api"
import {
  checkFiles,
  fileSize,
  UploadAborted,
  uploadAttachment,
  uploadRetryable,
} from "@/lib/chat/attachments"
import { cn } from "@/lib/utils"
import { FileTypeIcon } from "./attachments"

/** A file on its way into the message being written. */
export type Upload = {
  key: string
  name: string
  size: number
  mimeType: string
  /** Kept for a retry; absent for files restored from a draft (already uploaded). */
  file: File | null
  /** Thumbnail address: an object URL for a local picture, or the uploaded file's. */
  preview: string | null
  state: "uploading" | "failed" | "ready"
  /** 0..1 while uploading. */
  progress: number
  error: string | null
  /** Failed for a reason another try may fix (network, server). */
  retryable: boolean
  attachment: ChatAttachment | null
}

let nextKey = 0
const isImage = (mimeType: string) => mimeType.startsWith("image/")

// Frees a local thumbnail (files from a draft show the uploaded copy instead).
const release = (u: Upload) => {
  if (u.file && u.preview) URL.revokeObjectURL(u.preview)
}

const restored = (a: ChatAttachment): Upload => ({
  key: `u${nextKey++}`,
  name: a.name,
  size: a.size,
  mimeType: a.mimeType,
  file: null,
  preview: isImage(a.mimeType) ? a.url : null,
  state: "ready",
  progress: 1,
  error: null,
  retryable: false,
  attachment: a,
})

/**
 * The files attached to the message being written in `channelId`: each is uploaded as soon as
 * it is added (one request per file), and can be retried or removed. `initial` are files kept
 * with the conversation's draft. Leaving the conversation cancels uploads still running.
 */
export function useUploads(channelId: string | undefined, initial: readonly ChatAttachment[]) {
  // The list lives in a ref so callbacks never act on a stale copy; `render` shows changes.
  const list = useRef<Upload[]>([])
  const [, render] = useReducer((n: number) => n + 1, 0)
  const [errors, setErrors] = useState<string[]>([])
  const aborts = useRef(new Map<string, AbortController>())
  const started = useRef(false)
  if (!started.current) {
    started.current = true
    list.current = initial.map(restored)
  }

  const set = useCallback((next: Upload[]) => {
    list.current = next
    render()
  }, [])
  const patch = useCallback(
    (key: string, change: Partial<Upload>) =>
      set(list.current.map((u) => (u.key === key ? { ...u, ...change } : u))),
    [set],
  )

  const start = useCallback(
    (key: string, file: File) => {
      if (!channelId) return
      const controller = new AbortController()
      aborts.current.set(key, controller)
      let shown = 0
      uploadAttachment(channelId, file, {
        signal: controller.signal,
        onProgress: (p) => {
          // Every couple of percent is plenty for a bar.
          if (p - shown < 0.02 && p < 1) return
          shown = p
          patch(key, { progress: p })
        },
      })
        .then((attachment) => patch(key, { state: "ready", progress: 1, attachment }))
        .catch((err: unknown) => {
          if (err instanceof UploadAborted) return
          const message = uploadError(err)
          patch(key, {
            state: "failed",
            error: message,
            retryable: uploadRetryable(err),
          })
          setErrors((e) => [...e, `${file.name}: ${message}`])
        })
        .finally(() => aborts.current.delete(key))
    },
    [channelId, patch],
  )

  const add = useCallback(
    (files: readonly File[]) => {
      if (!channelId || files.length === 0) return
      const { accepted, errors } = checkFiles(files, list.current.length)
      setErrors(errors)
      const added = accepted.map((file): Upload => {
        const mimeType = chatAttachmentType(file.name) ?? file.type
        return {
          key: `u${nextKey++}`,
          name: file.name,
          size: file.size,
          mimeType,
          file,
          preview: isImage(mimeType) ? URL.createObjectURL(file) : null,
          state: "uploading",
          progress: 0,
          error: null,
          retryable: false,
          attachment: null,
        }
      })
      set([...list.current, ...added])
      for (const u of added) if (u.file) start(u.key, u.file)
    },
    [channelId, set, start],
  )

  const retry = useCallback(
    (key: string) => {
      const u = list.current.find((x) => x.key === key)
      if (!u?.file || u.state !== "failed") return
      patch(key, { state: "uploading", progress: 0, error: null })
      setErrors([])
      start(key, u.file)
    },
    [patch, start],
  )

  const remove = useCallback(
    (key: string) => {
      const u = list.current.find((x) => x.key === key)
      if (!u) return
      aborts.current.get(key)?.abort()
      // Uploaded but not sent: the server would keep it for a day otherwise.
      if (u.attachment) chatApi.deleteAttachment(u.attachment.id).catch(() => {})
      release(u)
      set(list.current.filter((x) => x.key !== key))
    },
    [set],
  )

  /** The message went out with the ready files; files that failed stay to be retried. */
  const sent = useCallback(() => {
    for (const u of list.current) if (u.state === "ready") release(u)
    set(list.current.filter((u) => u.state !== "ready"))
    setErrors([])
  }, [set])

  useEffect(
    () => () => {
      for (const c of aborts.current.values()) c.abort()
      for (const u of list.current) release(u)
    },
    [],
  )

  const uploads = list.current
  const readyKey = uploads.map((u) => (u.state === "ready" ? u.attachment?.id : "")).join(",")
  // biome-ignore lint/correctness/useExhaustiveDependencies: changes exactly when the ready files do
  const ready = useMemo(
    () => list.current.flatMap((u) => (u.state === "ready" && u.attachment ? [u.attachment] : [])),
    [readyKey],
  )

  return {
    uploads,
    ready,
    uploading: uploads.some((u) => u.state === "uploading"),
    errors,
    clearErrors: () => setErrors([]),
    add,
    retry,
    remove,
    sent,
  }
}

// Refusals from the server explain themselves; a lost connection says so.
const uploadError = (err: unknown): string =>
  err instanceof ApiError || !(err instanceof Error) ? errorMessage(err) : err.message

/** The files above the message box, scrolling sideways when there are many. */
export function UploadChips({
  uploads,
  onRetry,
  onRemove,
}: {
  uploads: readonly Upload[]
  onRetry: (key: string) => void
  onRemove: (key: string) => void
}) {
  if (uploads.length === 0) return null
  return (
    <ul
      aria-label="Attached files"
      className="flex gap-1.5 overflow-x-auto overscroll-x-contain px-0.5 pt-0.5 pb-1 [scrollbar-width:thin]"
    >
      {uploads.map((u) => (
        <li
          key={u.key}
          className={cn(
            "relative flex h-12 w-52 shrink-0 items-center gap-2 overflow-hidden rounded-lg border bg-muted/30 py-1.5 pr-7 pl-1.5",
            u.state === "failed" ? "border-destructive/40" : "border-border/70",
          )}
        >
          <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/70 bg-background text-muted-foreground">
            {u.preview ? (
              <img src={u.preview} alt="" className="size-full object-cover" />
            ) : (
              <FileTypeIcon mimeType={u.mimeType} className="size-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium" title={u.name}>
              {u.name}
            </span>
            <span className="flex items-center gap-1 text-[11px] text-subtle-foreground">
              {u.state === "uploading" ? (
                <span className="tabular-nums">
                  {u.progress > 0 ? `Uploading ${Math.round(u.progress * 100)}%` : "Uploading…"}
                </span>
              ) : u.state === "failed" ? (
                <>
                  <span className="truncate text-destructive-foreground" title={u.error ?? ""}>
                    {u.retryable ? "Failed" : "Not accepted"}
                  </span>
                  {u.retryable && u.file && (
                    <button
                      type="button"
                      onClick={() => onRetry(u.key)}
                      aria-label={`Retry ${u.name}`}
                      className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:underline [&_svg]:size-3"
                    >
                      <RotateCw aria-hidden />
                      Retry
                    </button>
                  )}
                </>
              ) : (
                fileSize(u.size)
              )}
            </span>
          </span>
          <button
            type="button"
            onClick={() => onRemove(u.key)}
            aria-label={`Remove ${u.name}`}
            title="Remove"
            className="absolute top-1 right-1 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
          >
            <X aria-hidden />
          </button>
          {u.state === "uploading" && (
            <span
              role="progressbar"
              aria-label={`Uploading ${u.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(u.progress * 100)}
              className="absolute inset-x-0 bottom-0 h-0.5 bg-border/60"
            >
              <span
                className="block h-full bg-primary transition-[width] duration-150"
                style={{ width: `${Math.max(4, u.progress * 100)}%` }}
              />
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
