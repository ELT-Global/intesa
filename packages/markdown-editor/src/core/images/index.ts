import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import { type EditorState, type Extension, Facet } from "@codemirror/state"
import { EditorView, WidgetType } from "@codemirror/view"

/** Uploads one image or video and resolves to the URL the Markdown should point at. */
export type UploadImage = (file: File) => Promise<string>

export type MediaKind = "image" | "video"

/** A picture or recording the document shows. */
export interface EditorMedia {
  kind: MediaKind
  src: string
  alt: string
}

/** Shows `media[index]` larger, with the document's other media to step through. */
export type OpenMedia = (media: EditorMedia[], index: number) => void

/**
 * Set, clicking a picture or a video opens it through this rather than placing the caret on its
 * Markdown; the Markdown is still reached with the keyboard.
 */
export const openMedia = Facet.define<OpenMedia, OpenMedia | null>({
  combine: (values) => values[0] ?? null,
})

// Videos are written as images, `![clip.webm](url)`, as GitHub shows an uploaded recording; the
// file name tells them apart, since an uploaded file's URL carries no extension.
const VIDEO = /\.(mp4|webm)$/i

/** Whether an `![alt](src)` shows a video or a picture. */
export const mediaKind = (src: string, alt: string): MediaKind =>
  VIDEO.test(alt.trim()) || VIDEO.test(src.split(/[?#]/)[0] ?? "") ? "video" : "image"

const IMAGE = /^!\[((?:\\.|[^\]\\])*)\]\(\s*<?([^\s>)]+)>?(?:\s+"[^"]*")?\s*\)$/

/** The alt text and URL of an `![alt](url)` image, when its URL is one we will load. */
export function parseImage(markdown: string) {
  const match = IMAGE.exec(markdown)
  if (!match) return null
  const [, alt = "", src = ""] = match
  // Same-origin paths, web URLs and this page's own blob: previews of images not yet uploaded;
  // anything else (javascript:, file:) stays text.
  if (!/^(\/(?!\/)|https?:\/\/|blob:)/i.test(src)) return null
  return { alt: alt.replace(/\\(.)/g, "$1"), src }
}

/** The media the document shows, in order, with where each one's Markdown starts. */
export function documentMedia(state: EditorState) {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state)
  const media: (EditorMedia & { from: number })[] = []
  tree.iterate({
    enter: (node) => {
      if (node.name !== "Image") return
      const image = parseImage(state.doc.sliceString(node.from, node.to))
      if (image) media.push({ ...image, kind: mediaKind(image.src, image.alt), from: node.from })
      return false
    },
  })
  return media
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    /** Whether a click opens the media (see `openMedia`) rather than placing the caret. */
    readonly opens = false,
  ) {
    super()
  }

  get kind() {
    return mediaKind(this.src, this.alt)
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = this.kind === "video" ? this.video() : this.image()
    if (this.opens) {
      dom.classList.add("cm-lp-media-opens")
      // Not mousedown's default either, which would focus the editor and so reveal Markdown.
      dom.addEventListener("mousedown", (event) => event.preventDefault())
      dom.addEventListener("click", (event) => {
        event.preventDefault()
        const open = view.state.facet(openMedia)
        if (!open) return
        const at = view.posAtDOM(dom)
        const media = documentMedia(view.state)
        const index = media.findIndex((m) => m.from === at)
        open(
          media.map(({ kind, src, alt }) => ({ kind, src, alt })),
          index >= 0
            ? index
            : Math.max(
                0,
                media.findIndex((m) => m.src === this.src),
              ),
        )
      })
    }
    return dom
  }

  private image() {
    const img = document.createElement("img")
    img.className = "cm-lp-image"
    img.src = this.src
    img.alt = this.alt
    img.title = this.alt
    img.loading = "lazy"
    // A broken image keeps its alt text visible instead of a zero-size box.
    img.addEventListener("error", () => img.classList.add("cm-lp-image-broken"))
    return img
  }

  // A still of the recording's first frame with a play mark; it plays where it opens, or, with
  // nowhere to open it, in place.
  private video() {
    const wrap = document.createElement("span")
    wrap.className = "cm-lp-video"
    wrap.title = this.alt
    const video = document.createElement("video")
    // The fragment asks for a frame a moment in, which browsers then show as the still.
    video.src = this.src.startsWith("blob:") ? this.src : `${this.src}#t=0.1`
    video.preload = "metadata"
    video.muted = true
    video.playsInline = true
    video.setAttribute("aria-label", this.alt)
    if (!this.opens) video.controls = true
    wrap.append(video)
    if (this.opens) {
      const play = document.createElement("span")
      play.className = "cm-lp-video-play"
      play.setAttribute("aria-hidden", "true")
      wrap.append(play)
    }
    return wrap
  }

  eq(other: ImageWidget): boolean {
    return this.src === other.src && this.alt === other.alt && this.opens === other.opens
  }

  // Clicking moves the caret onto the Markdown, revealing it, unless the click opens the media;
  // a video playing in place keeps its controls' clicks.
  ignoreEvent(event: Event): boolean {
    if (this.opens) return event.type.startsWith("mouse") || event.type === "click"
    return this.kind === "video" && event.target instanceof HTMLVideoElement
  }
}

const escapeAlt = (text: string) => text.replace(/[\\[\]]/g, "\\$&")

let uploads = 0

/** Inserts an upload placeholder at `pos` for each file, then swaps in the uploaded image. */
export function insertImages(view: EditorView, files: File[], pos: number, upload: UploadImage) {
  let at = pos
  for (const file of files) {
    // Unique, so the right placeholder is found however the document changed meanwhile.
    const placeholder = `![Uploading ${escapeAlt(file.name)}… #${++uploads}]()`
    const line = view.state.doc.lineAt(at)
    // Images sit on their own line, like GitHub's.
    const before = at > line.from ? "\n" : ""
    const insert = `${before}${placeholder}\n`
    view.dispatch({
      changes: { from: at, insert },
      selection: { anchor: at + insert.length },
      userEvent: "input.paste",
    })
    at += insert.length
    const settle = (text: string) => {
      if (!view.dom.isConnected) return
      const doc = view.state.doc.toString()
      const from = doc.indexOf(placeholder)
      if (from < 0) return
      // A failed upload takes its line break with it.
      const to =
        !text && doc[from + placeholder.length] === "\n"
          ? from + placeholder.length + 1
          : from + placeholder.length
      view.dispatch({ changes: { from, to, insert: text }, userEvent: "input.paste" })
    }
    upload(file).then(
      (url) => settle(`![${escapeAlt(file.name)}](${url})`),
      () => settle(""),
    )
  }
}

const pad = (n: number) => String(n).padStart(2, "0")

/**
 * Clipboard images arrive as "image.png" (or nameless); they are named after the moment they
 * were pasted. Files copied from a file manager keep their own names.
 */
export function screenshotName(file: File, at: Date, index = 0) {
  if (file.name && !/^image\.\w+$/i.test(file.name) && /\.\w+$/.test(file.name)) return file.name
  const subtype = file.type.split("/")[1]?.split(/[;+]/)[0] ?? "png"
  const extension = subtype === "jpeg" ? "jpg" : subtype
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  const time = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`
  return `Screenshot ${day} at ${time}${index ? ` (${index + 1})` : ""}.${extension}`
}

function imageFiles(list: FileList | null | undefined) {
  const at = new Date()
  return Array.from(list ?? [])
    .filter((file) => /^(image|video)\//.test(file.type))
    .map((file, i) => {
      const name = screenshotName(file, at, i)
      return name === file.name ? file : new File([file], name, { type: file.type })
    })
}

/**
 * Pasting or dropping images or videos uploads them and inserts them as Markdown images (a
 * video's file name marks it as one).
 */
export function imageUploads(upload: UploadImage): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const files = imageFiles(event.clipboardData?.files)
      if (!files.length) return false
      event.preventDefault()
      insertImages(view, files, view.state.selection.main.head, upload)
      return true
    },
    drop(event, view) {
      const files = imageFiles(event.dataTransfer?.files)
      if (!files.length) return false
      event.preventDefault()
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      insertImages(view, files, pos ?? view.state.selection.main.head, upload)
      return true
    },
  })
}
