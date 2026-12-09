import { z } from "zod"

// The server sends a request to every registered endpoint, so only the browsers' own push
// services are accepted: Chrome (and the other Chromium browsers), Firefox, Safari and Edge.
const PUSH_HOSTS = [
  (h: string) => h === "fcm.googleapis.com",
  (h: string) => h === "push.services.mozilla.com" || h.endsWith(".push.services.mozilla.com"),
  (h: string) => h.endsWith(".push.apple.com"),
  (h: string) => h.endsWith(".notify.windows.com"),
]

export function isPushEndpoint(endpoint: string) {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.port === "" &&
    PUSH_HOSTS.some((matches) => matches(url.hostname))
  )
}

const base64url = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9_-]+=*$/, "Use base64url")

const endpoint = z
  .string()
  .max(2000)
  .refine(isPushEndpoint, "Not a push service this server sends to")

// A browser PushSubscription as its toJSON() gives it.
export const subscriptionBody = z.object({
  endpoint,
  keys: z.object({ p256dh: base64url(200), auth: base64url(100) }),
})

export const endpointBody = z.object({ endpoint: z.string().max(2000) })
