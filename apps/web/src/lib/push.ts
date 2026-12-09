// Push notifications in this browser (ADR 0039): the service worker (public/sw.js), and turning
// notifications on and off for the signed-in person.

export type PushStatus =
  // The browser cannot show push notifications.
  | "unsupported"
  // iPhone and iPad: only once Intesa is added to the Home Screen.
  | "install-first"
  // The person blocked notifications for this site in the browser.
  | "denied"
  | "off"
  | "on"

const supported = () =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window

// iPadOS reports itself as a Mac, but a Mac has no touch points.
const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

/**
 * Registers the service worker (it makes the app installable), and navigates within the app
 * when a notification is clicked in an open window.
 */
export function registerServiceWorker(navigate: (href: string) => void) {
  if (!("serviceWorker" in navigator)) return () => {}
  navigator.serviceWorker.register("/sw.js").catch((err) => {
    console.warn("Service worker registration failed", err)
  })
  const onMessage = (e: MessageEvent) => {
    const href = e.data?.type === "navigate" ? e.data.href : undefined
    // Only paths in this app, never another site.
    if (typeof href === "string" && href.startsWith("/") && !href.startsWith("//")) navigate(href)
  }
  navigator.serviceWorker.addEventListener("message", onMessage)
  return () => navigator.serviceWorker.removeEventListener("message", onMessage)
}

async function currentSubscription() {
  if (!supported()) return null
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

async function call<T = undefined>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/me/push${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null
    throw new Error(data?.message ?? `Request failed (${res.status})`)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

export async function pushStatus(): Promise<PushStatus> {
  if (!supported()) return isIos() ? "install-first" : "unsupported"
  if (Notification.permission === "denied") return "denied"
  if (Notification.permission !== "granted") return "off"
  return (await currentSubscription()) ? "on" : "off"
}

const keyBytes = (base64url: string) => {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

const sameBytes = (a: ArrayBuffer | null, b: Uint8Array) => {
  if (!a || a.byteLength !== b.length) return false
  const view = new Uint8Array(a)
  return view.every((byte, i) => byte === b[i])
}

// Asks for permission (call it from a click: Safari requires one), subscribes, and tells the
// server. Throws with a message for the person when they say no.
export async function turnOnPush() {
  const permission = await Notification.requestPermission()
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications are blocked for this site. Allow them in the browser's site settings."
        : "Notifications were not allowed.",
    )
  }
  await subscribe()
}

// Subscribes with the server's key (keeping a subscription that already uses it) and saves it.
async function subscribe() {
  const registration = await navigator.serviceWorker.ready
  const { publicKey } = await call<{ publicKey: string }>("GET", "")
  const key = keyBytes(publicKey)
  let subscription = await registration.pushManager.getSubscription()
  // A subscription made for another server key cannot receive this server's pushes.
  if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  })
  await call("PUT", "/subscription", subscription.toJSON())
}

// Stops notifications in this browser, on the server and in the browser itself.
export async function turnOffPush() {
  const subscription = await currentSubscription()
  if (!subscription) return
  await call("DELETE", "/subscription", { endpoint: subscription.endpoint }).catch(() => {})
  await subscription.unsubscribe()
}

// True when the push service accepted the test notification.
export async function sendTestPush() {
  const subscription = await currentSubscription()
  if (!subscription) return false
  const { delivered } = await call<{ delivered: boolean }>("POST", "/test", {
    endpoint: subscription.endpoint,
  })
  return delivered
}

// Saves this browser's subscription again on each visit, so the server has the current one
// for whoever is signed in; one made for an older server key is replaced.
export async function syncPushSubscription() {
  if (!supported() || Notification.permission !== "granted") return
  if (!(await currentSubscription())) return
  await subscribe().catch(() => {})
}
