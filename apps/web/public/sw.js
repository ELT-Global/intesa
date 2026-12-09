// Intesa's service worker (ADR 0039). It makes the app installable and shows push notifications.
// It caches nothing, so a deploy is never held back by an old copy of the app.

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

// The server sends { title, body, url, tag } (apps/api/src/push/service.ts).
self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {}
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title || "Intesa", {
        body: data.body || "",
        // A newer notification for the same conversation or task replaces the older one, and
        // still alerts.
        tag: data.tag,
        renotify: Boolean(data.tag),
        icon: "/icon-192.png",
        badge: "/badge-96.png",
        data: { url: data.url || "/" },
      }),
      // A dot on the installed app's icon until the app sets the real count.
      self.navigator.setAppBadge ? self.navigator.setAppBadge().catch(() => {}) : undefined,
    ]),
  )
})

// Opens the notification's page in an Intesa window (the focused one if any), or a new window.
self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || "/", self.location.origin)
  if (url.origin !== self.location.origin) return
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const target = windows.find((w) => w.focused) || windows[0]
      if (!target) {
        await self.clients.openWindow(url.href)
        return
      }
      await target.focus()
      // The app navigates without reloading (lib/push.ts).
      target.postMessage({ type: "navigate", href: url.pathname + url.search })
    })(),
  )
})

const keyBytes = (base64url) => {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

// The browser replaced the subscription (it expired or its keys changed): subscribe again and
// tell the server, which keeps it for whoever is signed in.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch("/api/me/push", { credentials: "same-origin" })
      if (!res.ok) return
      const { publicKey } = await res.json()
      const subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      })
      await fetch("/api/me/push/subscription", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription.toJSON()),
      })
    })(),
  )
})
