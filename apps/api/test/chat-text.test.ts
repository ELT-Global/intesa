import { describe, expect, test } from "bun:test"
import { normalizeChannelName } from "../src/chat/schemas"
import { linkUrls, mentionedUserIds, taskKeys } from "../src/chat/text"
import { isPublicAddress, isPublicUrl, parsePreview } from "../src/chat/unfurl"

const A = "0b6f2c1e-3c4d-4e5f-8a9b-1c2d3e4f5a6b"
const B = "9f8e7d6c-5b4a-4c3d-9e2f-1a0b9c8d7e6f"

describe("message references", () => {
  test("mentions, once each, outside code", () => {
    expect(mentionedUserIds(`<@${A}> and <@${B}> and <@${A}> \`<@${B}>\``)).toEqual([A, B])
    expect(mentionedUserIds(`\`\`\`\n<@${A}>\n\`\`\`\nok`)).toEqual([])
  })

  test("task keys are upper case, whole words and outside code", () => {
    expect(taskKeys("WEB-12 and API-3, again WEB-12. utf-8 web-4 X-1 WEB-0 `WEB-9`")).toEqual([
      { projectKey: "WEB", number: 12 },
      { projectKey: "API", number: 3 },
    ])
    expect(taskKeys("see https://x.dev/WEB-12 or #WEB-13 or (WEB-14)")).toEqual([
      { projectKey: "WEB", number: 14 },
    ])
  })

  test("links drop trailing punctuation, skip code and stop at three", () => {
    expect(
      linkUrls(
        "Go to https://a.example/x?y=1. Then [docs](https://b.example/d), `https://code.example`",
      ),
    ).toEqual(["https://a.example/x?y=1", "https://b.example/d"])
    expect(linkUrls("http://1.example http://2.example http://3.example http://4.example")).toEqual(
      ["http://1.example/", "http://2.example/", "http://3.example/"],
    )
    expect(linkUrls("javascript:alert(1) ftp://x.example")).toEqual([])
  })

  test("channel names", () => {
    expect(normalizeChannelName(" #Design Review.2026 ")).toBe("design-review-2026")
  })
})

describe("link previews", () => {
  test("read Open Graph tags, falling back to the title and description", () => {
    const html = `<html><head>
      <title>Fallback</title>
      <meta property="og:title" content="Intesa &amp; you">
      <meta name='description' content='Plain'>
      <meta property="og:description" content="Ship &#8212; together">
      <meta property="og:image" content="/img/card.png">
      <meta property="og:site_name" content="Intesa">
      </head><body><meta property="og:title" content="ignored"></body></html>`
    expect(parsePreview(html, "https://intesa.example/page")).toEqual({
      kind: "page",
      title: "Intesa & you",
      description: "Ship — together",
      imageUrl: "https://intesa.example/img/card.png",
      siteName: "Intesa",
    })
    expect(parsePreview("<title> Just a title </title>", "https://x.example/")).toEqual({
      kind: "page",
      title: "Just a title",
      description: null,
      imageUrl: null,
      siteName: "x.example",
    })
    expect(parsePreview("<p>nothing</p>", "https://x.example/")).toBeNull()
    expect(
      parsePreview(
        '<title>t</title><meta property="og:image" content="javascript:alert(1)">',
        "https://x.example/",
      )?.imageUrl,
    ).toBeNull()
  })

  test("only public addresses are fetched", async () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, false])
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, true])
    }
    for (const url of [
      "http://localhost:3000/",
      "http://app.localhost/",
      "http://127.0.0.1/",
      "http://[::1]/",
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
      "http://user:pw@8.8.8.8/",
    ]) {
      expect([url, await isPublicUrl(new URL(url))]).toEqual([url, false])
    }
    expect(await isPublicUrl(new URL("https://8.8.8.8/"))).toBe(true)
  })
})
