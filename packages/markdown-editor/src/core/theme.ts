import { EditorView } from "@codemirror/view"

// Size and leading come from custom properties so a variant (the chat box) can set them from
// plain CSS; these injected styles would otherwise win over the stylesheet's layer.
export const editorTheme = EditorView.theme({
  "&": {
    fontSize: "var(--cm-font-size, 15px)",
    fontFamily: "var(--font-sans)",
    background: "transparent !important",
    color: "var(--foreground)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    background: "transparent !important",
    fontFamily: "inherit",
    lineHeight: "var(--cm-line-height, 1.75)",
    overflowX: "hidden",
  },
  ".cm-content": {
    background: "transparent !important",
    caretColor: "var(--foreground)",
    color: "var(--foreground)",
    wordBreak: "break-word",
    overflowWrap: "break-word",
  },
  ".cm-line": {
    paddingTop: "0",
    paddingBottom: "0",
    paddingLeft: "0",
    paddingRight: "0",
    color: "var(--foreground)",
  },
  ".cm-gutters": {
    display: "none",
  },
  ".cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--ring) 28%, transparent) !important",
  },
  "&.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--ring) 28%, transparent) !important",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--foreground)",
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    marginLeft: "-1px",
  },
  ".cm-activeLine": {
    background: "transparent !important",
  },
  ".cm-placeholder": {
    color: "var(--muted-foreground)",
  },
})
