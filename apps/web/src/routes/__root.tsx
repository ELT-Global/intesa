import { type QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useRouter,
} from "@tanstack/react-router"
import { type ReactNode, useEffect } from "react"
import { MutationErrorNotice } from "@/components/mutation-error-notice"
import { Message, RouteError } from "@/components/page"
import { buttonClass } from "@/components/ui/button"
import { Toaster } from "@/components/ui/toast"
import { registerServiceWorker } from "@/lib/push"
import { themeInitScript } from "@/lib/theme"
import appCss from "../styles.css?url"

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Intesa" },
      { name: "description", content: "Tasks, projects and the people doing them." },
      { name: "apple-mobile-web-app-title", content: "Intesa" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
    scripts: [{ children: themeInitScript }],
  }),
  component: RootComponent,
  notFoundComponent: () => (
    <Message title="Page not found." body="That address doesn't lead anywhere.">
      <Link to="/" className={buttonClass("outline")}>
        Go home
      </Link>
    </Message>
  ),
  errorComponent: RouteError,
})

function RootComponent() {
  const { queryClient } = Route.useRouteContext()
  const router = useRouter()
  useEffect(() => registerServiceWorker((href) => void router.navigate({ href })), [router])
  return (
    <RootDocument>
      <QueryClientProvider client={queryClient}>
        <Outlet />
        <MutationErrorNotice />
        <Toaster />
      </QueryClientProvider>
    </RootDocument>
  )
}

// The theme script sets the class before paint; React must not reset it on hydration.
function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
