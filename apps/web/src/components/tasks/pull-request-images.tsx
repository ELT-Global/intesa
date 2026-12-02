import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Lightbox } from "@/components/ui/lightbox"
import { type PullRequestImage, pullRequestImagesQuery, type TaskDetail } from "@/lib/tasks"

const altText = (image: PullRequestImage) =>
  image.alt ?? `Screenshot from ${image.repo}#${image.number}`

/**
 * Screenshots from the linked PRs' descriptions, shown with the description so they need not
 * be uploaded again. They stay on GitHub: nothing is stored here, and they cannot be edited.
 */
export function PullRequestImages({ task }: { task: TaskDetail }) {
  const query = useQuery(
    pullRequestImagesQuery(
      task.id,
      task.pullRequests.map((pr) => pr.id),
    ),
  )
  const [open, setOpen] = useState<number | null>(null)
  const images = query.data ?? []
  if (images.length === 0) return null

  // A private repository's addresses expire after a few minutes; ask for fresh ones once they
  // have had time to, rather than again on every image that fails.
  function refresh() {
    if (!query.isFetching && Date.now() - query.dataUpdatedAt > 60_000) void query.refetch()
  }

  return (
    <section aria-label="Images from pull requests" className="-mt-2 flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">From pull requests</h3>
      <ul className="flex flex-wrap gap-2">
        {images.map((image, i) => (
          <li key={image.src}>
            <button
              type="button"
              onClick={() => setOpen(i)}
              aria-label={`View ${altText(image)}`}
              title={`${image.repo}#${image.number}`}
              className="block h-20 w-32 cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted outline-none transition-colors hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={image.src}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={refresh}
                // Whole, not cropped: screenshots are often wide strips or mostly empty space.
                className="size-full object-contain"
              />
            </button>
          </li>
        ))}
      </ul>
      <Lightbox
        images={images.map((image) => ({ src: image.src, alt: altText(image) }))}
        index={open !== null && open < images.length ? open : null}
        onIndexChange={setOpen}
        onImageError={refresh}
        caption={(i) => {
          const image = images[i]
          if (!image) return null
          return (
            <>
              {image.alt && <span className="mr-2">{image.alt}</span>}
              <a
                href={`https://github.com/${image.repo}/pull/${image.number}`}
                target="_blank"
                rel="noreferrer"
                className="text-white/70 underline-offset-2 hover:text-white hover:underline"
              >
                {image.repo}#{image.number}
              </a>
            </>
          )
        }}
      />
    </section>
  )
}
