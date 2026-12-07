import type { ChatEmbed } from "@/lib/chat/api"

const isWeb = (url: string | null): url is string => !!url && /^https?:\/\//i.test(url)

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Link previews under a message: a card per page, or the picture itself for image links. */
export function Embeds({ embeds }: { embeds: readonly ChatEmbed[] }) {
  const shown = embeds.filter((e) => isWeb(e.url))
  if (shown.length === 0) return null
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {shown.map((embed) =>
        embed.kind === "image" ? (
          <a
            key={embed.url}
            href={embed.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-fit max-w-full"
          >
            <img
              src={isWeb(embed.imageUrl) ? embed.imageUrl : embed.url}
              alt={embed.title ?? ""}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="max-h-[300px] max-w-full rounded-lg border border-border/70 object-contain"
            />
          </a>
        ) : (
          <PageCard key={embed.url} embed={embed} />
        ),
      )}
    </div>
  )
}

function PageCard({ embed }: { embed: ChatEmbed }) {
  const title = embed.title ?? embed.url
  return (
    <div className="flex max-w-md gap-3 rounded-lg border border-border/70 bg-muted/30 p-2.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11px] text-subtle-foreground">
          {embed.siteName ?? hostOf(embed.url)}
        </div>
        <a
          href={embed.url}
          target="_blank"
          rel="noopener noreferrer"
          className="line-clamp-2 text-[13px] font-medium hover:underline hover:underline-offset-2"
        >
          {title}
        </a>
        {embed.description && (
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{embed.description}</p>
        )}
      </div>
      {isWeb(embed.imageUrl) && (
        <img
          src={embed.imageUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-16 shrink-0 rounded-md border border-border/70 object-cover"
        />
      )}
    </div>
  )
}
