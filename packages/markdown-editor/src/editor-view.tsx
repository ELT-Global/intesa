import { defaultKeymap, history, historyKeymap, redo } from "@codemirror/commands"
import { Annotation, Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state"
import { EditorView, keymap, placeholder as placeholderExt } from "@codemirror/view"
import { useEffect, useImperativeHandle, useRef } from "react"
import {
  createMarkdownEditorExtensions,
  enterOrSubmit,
  highlights as highlightsExt,
  imageUploads,
  newlineContinue,
  openMedia,
} from "./core"
import type { EditorViewProps, MarkdownEditorProps } from "./types"

/** Marks the transactions that copy the `value` prop into the document, so they are not echoed. */
const external = Annotation.define<boolean>()

/** Holds the content attributes so `label`, `keepsEscape` and the extras can change after creation. */
const attrs = new Compartment()

/** Holds the chip highlighting, so the picked names can change after creation. */
const chips = new Compartment()

// Mod-Enter belongs to the surrounding form ("submit"); the default keymap would insert a
// blank line instead.
const baseKeymap = defaultKeymap.filter((b) => b.key !== "Mod-Enter")

const contentAttrs = (
  label: string,
  keepsEscape: boolean | undefined,
  extra: MarkdownEditorProps["contentAttributes"],
) => {
  const defined: Record<string, string> = {}
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value !== undefined) defined[name] = value
  }
  return EditorView.contentAttributes.of({
    ...defined,
    "aria-label": label,
    "aria-multiline": "true",
    ...(keepsEscape ? { "data-keeps-escape": "" } : {}),
  })
}

const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229

/** The smallest change turning `from` into `to`, so a replaced text keeps what did not change. */
function diff(from: string, to: string) {
  let start = 0
  const max = Math.min(from.length, to.length)
  while (start < max && from[start] === to[start]) start++
  let a = from.length
  let b = to.length
  while (a > start && b > start && from[a - 1] === to[b - 1]) {
    a--
    b--
  }
  return { from: start, to: a, insert: to.slice(start, b) }
}

export default function MarkdownEditorView({
  value,
  onChange,
  label,
  placeholder,
  maxLength,
  autoFocus,
  keepsEscape,
  restore,
  uploadImage,
  onOpenMedia,
  readOnly,
  ref,
  onSelectionChange,
  onKey,
  onSubmit,
  onPaste,
  contentAttributes,
  highlights,
}: EditorViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const uploadRef = useRef(uploadImage)
  uploadRef.current = uploadImage
  const openRef = useRef(onOpenMedia)
  openRef.current = onOpenMedia
  const selectRef = useRef(onSelectionChange)
  selectRef.current = onSelectionChange
  const keyRef = useRef(onKey)
  keyRef.current = onKey
  const submitRef = useRef(onSubmit)
  submitRef.current = onSubmit
  const pasteRef = useRef(onPaste)
  pasteRef.current = onPaste
  // The last text this editor produced or was given; lets the sync effect skip echoes
  // without serialising the document on every render.
  const synced = useRef(value)
  // Whether the caret has been put somewhere (focus, a click, setText); until then focus()
  // moves it to the end rather than leaving it at the start.
  const placed = useRef(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: the view is created once; later prop changes are synced below
  useEffect(() => {
    const parent = host.current
    if (!parent) return
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        extensions: [
          // Before every keymap, so the owner's keys (a suggestion list, Escape) and the
          // message-box Enter win over list and code-block Enter.
          Prec.highest(
            EditorView.domEventHandlers({
              keydown(event, view) {
                if (isComposing(event)) return false
                if (keyRef.current?.(event)) return true
                const submit = submitRef.current
                if (!submit || event.key !== "Enter" || event.altKey || view.state.readOnly) {
                  return false
                }
                if (event.ctrlKey || event.metaKey) {
                  submit()
                  return true
                }
                return event.shiftKey ? newlineContinue(view) : enterOrSubmit(view, submit)
              },
              paste: (event) => pasteRef.current?.(event) ?? false,
            }),
          ),
          history(),
          keymap.of([
            { key: "Mod-Shift-z", run: redo, preventDefault: true },
            ...baseKeymap,
            ...historyKeymap,
          ]),
          ...createMarkdownEditorExtensions(),
          attrs.of(contentAttrs(label, keepsEscape, contentAttributes)),
          chips.of(highlights ? highlightsExt(highlights) : []),
          placeholder ? placeholderExt(placeholder) : [],
          uploadImage ? imageUploads((file) => uploadRef.current?.(file) ?? Promise.reject()) : [],
          onOpenMedia ? openMedia.of((media, index) => openRef.current?.(media, index)) : [],
          maxLength ? EditorState.changeFilter.of((tr) => tr.newDoc.length <= maxLength) : [],
          readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
          EditorView.updateListener.of((u) => {
            if (u.focusChanged && u.view.hasFocus) placed.current = true
            if (u.docChanged && !u.transactions.some((t) => t.annotation(external))) {
              synced.current = u.state.doc.toString()
              onChangeRef.current?.(synced.current)
            }
            if (u.docChanged || u.selectionSet) selectRef.current?.(u.state.selection.main.head)
          }),
        ],
      }),
    })
    view.current = v

    if (restore) {
      const end = v.state.doc.length
      v.dispatch({
        selection: EditorSelection.range(Math.min(restore.from, end), Math.min(restore.to, end)),
      })
      v.focus()
    } else if (autoFocus) {
      v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length) })
      v.focus()
    }
    return () => {
      v.destroy()
      view.current = null
    }
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        const v = view.current
        if (!v) return
        if (!placed.current) v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length) })
        placed.current = true
        v.focus()
      },
      setText(text, caret = text.length) {
        const v = view.current
        if (!v) return
        placed.current = true
        v.dispatch({
          changes: diff(v.state.doc.toString(), text),
          selection: EditorSelection.cursor(Math.max(0, Math.min(caret, text.length))),
          scrollIntoView: true,
          userEvent: "input",
        })
      },
    }),
    [],
  )

  // Compared as text: a caller passing a fresh object each render must not reconfigure.
  const extraKey = JSON.stringify(contentAttributes ?? {})
  // biome-ignore lint/correctness/useExhaustiveDependencies: extraKey stands for contentAttributes
  useEffect(() => {
    view.current?.dispatch({
      effects: attrs.reconfigure(contentAttrs(label, keepsEscape, contentAttributes)),
    })
  }, [label, keepsEscape, extraKey])

  const highlightKey = JSON.stringify(highlights ?? null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: highlightKey stands for highlights
  useEffect(() => {
    view.current?.dispatch({
      effects: chips.reconfigure(highlights ? highlightsExt(highlights) : []),
    })
  }, [highlightKey])

  useEffect(() => {
    const v = view.current
    if (!v || value === synced.current) return
    synced.current = value
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: value },
      annotations: external.of(true),
    })
  }, [value])

  return <div ref={host} className="cm-host" />
}
