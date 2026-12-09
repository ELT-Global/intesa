import { expect, type Page, test } from "@playwright/test"
import { signIn, uniqueEmail } from "../support/auth"

test("the app is installable: manifest, icons and an active service worker", async ({ page }) => {
  await page.goto("/login")

  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href")
  expect(manifestHref).toBe("/manifest.webmanifest")
  const manifest = await page.request.get(manifestHref as string)
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json")
  const { icons, display, start_url } = await manifest.json()
  expect({ display, start_url }).toEqual({ display: "standalone", start_url: "/" })

  const assets = [
    ...icons.map((i: { src: string }) => i.src),
    "/favicon.ico",
    "/favicon.svg",
    "/apple-touch-icon.png",
    "/badge-96.png",
  ]
  for (const src of assets) {
    const res = await page.request.get(src)
    expect(res.status(), src).toBe(200)
    expect(res.headers()["content-type"], src).toMatch(/^image\//)
  }

  // Always revalidated, so a deploy's new worker is picked up.
  const sw = await page.request.get("/sw.js")
  expect(sw.headers()["cache-control"]).toBe("no-cache")
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL))
    .toMatch(/\/sw\.js$/)
})

// Headless Chromium has no push service and reports notifications as blocked whatever the
// permission, so the permission is granted here and the PushManager hands out a fixed
// subscription (kept in localStorage, like a real one survives reloads). The server is real: it
// validates and stores what the page sends.
async function fakePushManager(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "granted" })
    Notification.requestPermission = async () => "granted"
    const KEY = "e2e-push-subscription"
    const make = () => ({
      endpoint: "https://fcm.googleapis.com/fcm/send/e2e-device",
      options: { applicationServerKey: null },
      toJSON: () => ({
        endpoint: "https://fcm.googleapis.com/fcm/send/e2e-device",
        keys: {
          p256dh:
            "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
          auth: "tBHItJI5svbpez7KI4CCXg",
        },
      }),
      unsubscribe: async () => {
        localStorage.removeItem(KEY)
        return true
      },
    })
    PushManager.prototype.getSubscription = async () =>
      (localStorage.getItem(KEY) ? make() : null) as never
    PushManager.prototype.subscribe = async () => {
      localStorage.setItem(KEY, "1")
      return make() as never
    }
  })
}

test("turn notifications on and off for this device, and off again on sign-out", async ({
  page,
}) => {
  await fakePushManager(page)
  await signIn(page, { email: uniqueEmail("ada"), name: "Ada" })
  const saved: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/me/push/subscription")) saved.push(r.method())
  })

  await page.goto("/settings")
  const panel = page.locator("section", {
    has: page.getByRole("heading", { name: "Notifications" }),
  })
  await panel.getByRole("button", { name: "Turn on for this device" }).click()
  await expect(panel.getByRole("button", { name: "Turn off" })).toBeVisible()
  await expect(panel.getByText("On", { exact: true })).toBeVisible()
  expect(saved).toEqual(["PUT"])

  // Each visit saves the subscription again for whoever is signed in.
  await page.reload()
  await expect(panel.getByRole("button", { name: "Turn off" })).toBeVisible()
  await expect.poll(() => saved).toEqual(["PUT", "PUT"])

  await panel.getByRole("button", { name: "Turn off" }).click()
  await expect(panel.getByRole("button", { name: "Turn on for this device" })).toBeVisible()
  expect(saved).toEqual(["PUT", "PUT", "DELETE"])

  // Signing out turns them off in this browser too.
  await panel.getByRole("button", { name: "Turn on for this device" }).click()
  await expect(panel.getByRole("button", { name: "Turn off" })).toBeVisible()
  await page.getByRole("button", { name: "Sign out" }).click()
  await page.waitForURL(/\/login$/)
  expect(saved.at(-1)).toBe("DELETE")
  expect(await page.evaluate(() => localStorage.getItem("e2e-push-subscription"))).toBeNull()
})

test("explains why notifications cannot be turned on when the site is blocked", async ({
  browser,
}) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "denied" })
  })
  await signIn(page, { email: uniqueEmail("ben"), name: "Ben" })
  await page.goto("/settings")
  await expect(page.getByText("Notifications are blocked for this site.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Turn on for this device" })).toHaveCount(0)
  await context.close()
})
