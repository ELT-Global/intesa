import { TASK_STATUSES, type TaskStatus } from "@intesa/task-query"
import { Link } from "@tanstack/react-router"
import { memo, useMemo } from "react"
import Markdown, { type Components, type Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import { StatusIcon } from "@/components/tasks/properties"
import type { ChatTaskRef } from "@/lib/chat/api"
import { remarkChat } from "@/lib/chat/remark-chat"
import { cn } from "@/lib/utils"

/** Only web and mail links survive; anything else (javascript:, data:, relative) is dropped. */
export function safeUrl(url: string): string {
  return /^(https?:|mailto:)/i.test(url.trim()) ? url : ""
}

const asStatus = (s: string): TaskStatus =>
  (TASK_STATUSES as readonly string[]).includes(s) ? (s as TaskStatus) : "todo"

// Compact message typography: 13.5px body, tight paragraphs, monospace code that scrolls
// sideways instead of wrapping.
const prose = cn(
  "min-w-0 break-words text-[13.5px] leading-[1.5] text-foreground",
  "[&_p]:my-0 [&_p+p]:mt-1.5 [&_p+ul]:mt-1 [&_p+ol]:mt-1 [&_ul+p]:mt-1 [&_ol+p]:mt-1",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5",
  // GFM task lists: the checkbox is the marker.
  "[&_.contains-task-list]:list-none [&_.contains-task-list]:pl-1 [&_.task-list-item_input]:mr-1.5 [&_.task-list-item_input]:align-middle",
  "[&_blockquote]:my-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-2.5 [&_blockquote]:text-muted-foreground",
  "[&_pre]:my-1 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border/70 [&_pre]:bg-muted/40 [&_pre]:p-2.5 [&_pre]:font-mono [&_pre]:text-[12px] [&_pre]:leading-[1.55]",
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-px [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12px]",
  "[&_hr]:my-2 [&_hr]:border-border [&_del]:text-muted-foreground",
  "[&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1",
)

const heading = ({ children }: { children?: React.ReactNode }) => (
  <p className="text-[14px] font-semibold">{children}</p>
)

export const ChatMarkdown = memo(function ChatMarkdown({
  body,
  tasks,
  slug,
  meId,
  names,
  className,
}: {
  body: string
  /** Tasks the server found in the body; only these keys become chips. */
  tasks: readonly ChatTaskRef[]
  slug: string
  meId: string
  /** User id -> display name, for mention chips. */
  names: ReadonlyMap<string, string>
  className?: string
}) {
  const plugins = useMemo(
    (): NonNullable<Options["remarkPlugins"]> => [
      remarkGfm,
      [remarkChat, { taskKeys: new Set(tasks.map((t) => t.key)) }],
    ],
    [tasks],
  )
  const components = useMemo(
    (): Components => ({
      a: ({ href, children }) =>
        href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-foreground/30 underline-offset-2 transition-colors hover:decoration-foreground"
          >
            {children}
          </a>
        ) : (
          <span>{children}</span>
        ),
      img: ({ src, alt }) =>
        typeof src === "string" && src ? (
          <img
            src={src}
            alt={alt ?? ""}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="my-1 inline-block max-h-[300px] max-w-full rounded-md border border-border/70"
          />
        ) : null,
      h1: heading,
      h2: heading,
      h3: heading,
      h4: heading,
      h5: heading,
      h6: heading,
      table: ({ children }) => (
        <div className="my-1 max-w-full overflow-x-auto">
          <table className="border-collapse text-[12.5px]">{children}</table>
        </div>
      ),
      span: ({ node: _node, children, ...props }) => {
        const data = props as Record<string, unknown>
        const mention = data["data-mention"]
        const taskKey = data["data-task"]
        if (typeof mention === "string") {
          const isMe = mention === meId
          return (
            <span
              className={cn(
                "rounded px-0.5 font-medium",
                isMe ? "bg-warning/15 text-warning-foreground" : "bg-muted text-foreground",
              )}
            >
              @{names.get(mention) ?? "unknown"}
            </span>
          )
        }
        const task = typeof taskKey === "string" && tasks.find((t) => t.key === taskKey)
        if (task) {
          return (
            <Link
              to="/w/$slug/projects/$projectId"
              params={{ slug, projectId: task.projectId }}
              search={{ task: task.id }}
              title={`${task.key} ${task.title}`}
              className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-muted/55 px-1.5 align-bottom text-[12px] leading-5 transition-colors hover:bg-accent"
            >
              <StatusIcon status={asStatus(task.status)} className="size-3" />
              <span className="font-mono text-[11px] text-subtle-foreground">{task.key}</span>
              <span className="max-w-56 truncate">{task.title}</span>
            </Link>
          )
        }
        return <span {...props}>{children}</span>
      },
    }),
    [slug, meId, names, tasks],
  )
  return (
    <div className={cn(prose, className)}>
      <Markdown remarkPlugins={plugins} components={components} urlTransform={safeUrl}>
        {body}
      </Markdown>
    </div>
  )
})
