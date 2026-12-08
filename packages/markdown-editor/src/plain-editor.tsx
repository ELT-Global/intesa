import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react"
import type { MarkdownEditorProps } from "./types"

const head = (el: HTMLTextAreaElement) =>
  el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd

/**
 * A textarea styled like the editor. It is interactive on the first paint, before the
 * CodeMirror chunk has arrived; `MarkdownEditor` reads its focus and caret when swapping.
 * It is also what stays when the chunk cannot be fetched, so it honours the same keys, paste
 * hook and handle as the editor, with Enter simply submitting unless Shift is held.
 */
export function PlainEditor({
  value,
  onChange,
  label,
  placeholder,
  maxLength,
  autoFocus,
  keepsEscape,
  readOnly,
  ref,
  onSelectionChange,
  onKey,
  onSubmit,
  onPaste,
  contentAttributes,
}: MarkdownEditorProps) {
  const area = useRef<HTMLTextAreaElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const selectRef = useRef(onSelectionChange)
  selectRef.current = onSelectionChange
  // As in the editor: until the caret has been put somewhere, focus() moves it to the end.
  const placed = useRef(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: the value drives the height
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [value])

  useEffect(() => {
    const el = area.current
    if (!autoFocus || !el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        const el = area.current
        if (!el) return
        const first = !placed.current
        el.focus()
        if (first) el.setSelectionRange(el.value.length, el.value.length)
      },
      setText(text, caret = text.length) {
        const el = area.current
        if (!el) return
        placed.current = true
        // Written straight to the element so the caret can be placed now; the parent's
        // re-render with the same value then leaves it alone.
        el.value = text
        const at = Math.max(0, Math.min(caret, text.length))
        el.setSelectionRange(at, at)
        onChangeRef.current?.(text)
        selectRef.current?.(at)
      },
    }),
    [],
  )

  const extra: Record<string, string> = {}
  for (const [name, attr] of Object.entries(contentAttributes ?? {})) {
    if (attr !== undefined) extra[name] = attr
  }

  return (
    <textarea
      {...extra}
      ref={area}
      className="cm-plain"
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      rows={1}
      value={value}
      readOnly={readOnly}
      data-keeps-escape={keepsEscape ? "" : undefined}
      onChange={(e) => {
        onChange?.(e.target.value)
        onSelectionChange?.(head(e.target))
      }}
      onSelect={(e) => onSelectionChange?.(head(e.currentTarget))}
      onFocus={() => {
        placed.current = true
      }}
      onKeyDown={(e) => {
        const event = e.nativeEvent
        if (event.isComposing || event.keyCode === 229) return
        if (onKey?.(event)) {
          e.preventDefault()
          return
        }
        if (onSubmit && e.key === "Enter" && !e.shiftKey && !e.altKey && !readOnly) {
          e.preventDefault()
          onSubmit()
        }
      }}
      onPaste={(e) => {
        if (onPaste?.(e.nativeEvent)) e.preventDefault()
      }}
    />
  )
}
