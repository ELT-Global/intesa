import {
  MarkdownEditor as Editor,
  type EditorMedia,
  type MarkdownEditorProps,
} from "@intesa/markdown-editor"
import { useState } from "react"
import { Lightbox } from "@/components/ui/lightbox"

/**
 * The Markdown editor, where clicking a picture or a video opens it in the spotlight, with the
 * document's others to step through, instead of revealing its Markdown to edit. The Markdown is
 * still reached with the keyboard.
 */
export function MarkdownEditor(props: MarkdownEditorProps) {
  // Kept after closing, so the spotlight keeps its picture while it animates out.
  const [media, setMedia] = useState<EditorMedia[]>([])
  const [index, setIndex] = useState<number | null>(null)
  return (
    <>
      <Editor
        {...props}
        onOpenMedia={(next, at) => {
          setMedia(next)
          setIndex(at)
        }}
      />
      <Lightbox images={media} index={index} onIndexChange={setIndex} />
    </>
  )
}
