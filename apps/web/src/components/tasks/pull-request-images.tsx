import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Lightbox, VideoThumbnail } from "@/components/ui/lightbox"
import { type PullRequestImage, pullRequestImagesQuery, type TaskDetail } from "@/lib/tasks"

const altText = (media: PullRequestImage) =>
  media.alt ??
  `${media.kind === "video" ? "Recording" : "Screenshot"} from ${media.repo}#${media.number}`

/**
 * Screenshots and recordings from the linked PRs' descriptions, shown with the description so
 * they need not be uploaded again. They stay on GitHub: nothing is stored here, and they cannot
 * be edited. Each opens in the spotlight, where a recording plays and can be sought through.
 */
export function PullRequestImages({ task }: { task: TaskDetail }) {
  const query = useQuery(
    pullRequestImagesQuery(
      task.id,
      task.pullRequests.map((pr) => pr.id),
    ),
  )
  const [open, setOpen] = useState<number | null>(null)
  const media = query.data ?? []
  if (media.length === 0) return null

  // A private repository's addresses expire after a few minutes; ask for fresh ones once they
  // have had time to, rather than again on every file that fails.
  function refresh() {
    if (!query.isFetching && Date.now() - query.dataUpdatedAt > 60_000) void query.refetch()
  }

  return (
    <section aria-label="Media from pull requests" className="-mt-2 flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">From pull requests</h3>
      <ul className="flex flex-wrap gap-2">
        {media.map((item, i) => (
          <li key={item.src}>
            <button
              type="button"
              onClick={() => setOpen(i)}
              aria-label={`${item.kind === "video" ? "Play" : "View"} ${altText(item)}`}
              title={`${item.repo}#${item.number}`}
              className="group/thumb block h-20 w-32 cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted outline-none transition-colors hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
            >
              {item.kind === "video" ? (
                <VideoThumbnail src={item.src} fit="contain" onError={refresh} />
              ) : (
                <img
                  src={item.src}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={refresh}
                  // Whole, not cropped: screenshots are often wide strips or mostly empty space.
                  className="size-full object-contain"
                />
              )}
            </button>
          </li>
        ))}
      </ul>
      <Lightbox
        images={media.map((item) => ({ src: item.src, alt: altText(item), kind: item.kind }))}
        index={open !== null && open < media.length ? open : null}
        onIndexChange={setOpen}
        onImageError={refresh}
        caption={(i) => {
          const item = media[i]
          if (!item) return null
          return (
            <>
              {item.alt && <span className="mr-2">{item.alt}</span>}
              <a
                href={`https://github.com/${item.repo}/pull/${item.number}`}
                target="_blank"
                rel="noreferrer"
                className="text-white/70 underline-offset-2 hover:text-white hover:underline"
              >
                {item.repo}#{item.number}
              </a>
            </>
          )
        }}
      />
    </section>
  )
}
