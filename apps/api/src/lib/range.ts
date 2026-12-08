// Serving stored bytes in part, as a browser asks for when it seeks in a video: without it a
// recording plays only from the start, and an MP4 whose index sits at the end may not play.

type Range = { start: number; end: number }

/**
 * The one byte range a `Range` header asks of `size` bytes: null to send them all (no header,
 * several ranges, or one this does not read), "unsatisfiable" when it starts past the end.
 */
export function byteRange(
  header: string | null | undefined,
  size: number,
): Range | null | "unsatisfiable" {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "")
  if (!match) return null
  const [, first = "", last = ""] = match
  if (!first) {
    if (!last) return null
    // "bytes=-500": the last 500 bytes.
    const length = Number(last)
    return length && size ? { start: Math.max(0, size - length), end: size - 1 } : "unsatisfiable"
  }
  const start = Number(first)
  if (start >= size) return "unsatisfiable"
  const end = last ? Number(last) : size - 1
  if (end < start) return null
  return { start, end: Math.min(end, size - 1) }
}

/** `content` with `headers`, or the part of it `range` (a request's Range header) asks for. */
export function bytesResponse(
  content: Uint8Array,
  headers: Record<string, string>,
  range?: string | null,
) {
  const size = content.length
  const part = byteRange(range, size)
  if (part === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" },
    })
  const body = part ? content.subarray(part.start, part.end + 1) : content
  return new Response(new Uint8Array(body), {
    status: part ? 206 : 200,
    headers: {
      ...headers,
      "Accept-Ranges": "bytes",
      "Content-Length": String(body.length),
      ...(part ? { "Content-Range": `bytes ${part.start}-${part.end}/${size}` } : {}),
    },
  })
}
