import { useCallback, useSyncExternalStore } from "react"

export type Theme = "dark" | "light"

export const THEME_KEY = "intesa-theme"

// The page background per theme, for the browser's toolbar and the installed app's title bar.
const THEME_COLORS: Record<Theme, string> = { dark: "#141414", light: "#ffffff" }

// Runs inline in <head> so the class is set before first paint. Dark unless the user chose light.
// It also adds the theme-color tag, which follows the user's choice rather than the system's.
export const themeInitScript = `var dark=true;try{dark=localStorage.getItem("${THEME_KEY}")!=="light"}catch(e){}document.documentElement.classList.toggle("dark",dark);var m=document.querySelector('meta[name="theme-color"]')||document.head.appendChild(document.createElement("meta"));m.name="theme-color";m.content=dark?"${THEME_COLORS.dark}":"${THEME_COLORS.light}";document.head.appendChild(m)`

const listeners = new Set<() => void>()

function current(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

export function useTheme() {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    current,
    () => "dark" as Theme,
  )
  const setTheme = useCallback((next: Theme) => {
    document.documentElement.classList.toggle("dark", next === "dark")
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[next])
    try {
      localStorage.setItem(THEME_KEY, next)
    } catch {}
    for (const l of listeners) l()
  }, [])
  return { theme, setTheme }
}
