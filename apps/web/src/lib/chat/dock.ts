import { useSyncExternalStore } from "react"

// The chat dock: small conversation popups along the bottom right of every page but the chat
// page, opened from a notification. Kept per workspace in localStorage, so a reload or a trip
// through the chat page brings them back as they were.

export type DockPopup = {
  channelId: string
  collapsed: boolean
  /** Counts channel messages that arrived while collapsed; each one replays a header effect. */
  attention?: number
  /** Counts requests to put the cursor in its message box. */
  focus?: number
}

/** Newest first; the first one sits in the corner. */
export type DockState = readonly DockPopup[]

const EMPTY: DockState = []

// Popups are 20rem wide: three side by side need a desktop, two a tablet.
export function dockCapacity(viewportWidth: number): number {
  if (viewportWidth >= 1280) return 3
  if (viewportWidth >= 768) return 2
  return 1
}

/** Keeps the newest `max` popups. */
export function capPopups(state: DockState, max: number): DockState {
  return state.length > max ? state.slice(0, max) : state
}

/** Opens a conversation expanded and in front, or brings an open one there. */
export function openPopup(
  state: DockState,
  channelId: string,
  { focus = false, max = Number.POSITIVE_INFINITY }: { focus?: boolean; max?: number } = {},
): DockState {
  const existing = state.find((p) => p.channelId === channelId)
  const next: DockPopup = { channelId, collapsed: false }
  if (focus) next.focus = (existing?.focus ?? 0) + 1
  return capPopups([next, ...state.filter((p) => p.channelId !== channelId)], max)
}

function change(state: DockState, channelId: string, fn: (p: DockPopup) => DockPopup) {
  let changed = false
  const next = state.map((p) => {
    if (p.channelId !== channelId) return p
    const after = fn(p)
    if (after !== p) changed = true
    return after
  })
  return changed ? next : state
}

const expanded = ({ attention: _, ...p }: DockPopup): DockPopup => ({ ...p, collapsed: false })

export const collapsePopup = (state: DockState, channelId: string) =>
  change(state, channelId, (p) => (p.collapsed ? p : { ...p, collapsed: true }))

export const expandPopup = (state: DockState, channelId: string) =>
  change(state, channelId, (p) => (p.collapsed ? expanded(p) : p))

export const togglePopup = (state: DockState, channelId: string) =>
  change(state, channelId, (p) => (p.collapsed ? expanded(p) : { ...p, collapsed: true }))

export function closePopup(state: DockState, channelId: string): DockState {
  return state.some((p) => p.channelId === channelId)
    ? state.filter((p) => p.channelId !== channelId)
    : state
}

/**
 * A message from someone else arrived. A collapsed popup comes back up for a direct message
 * or a mention; other channel messages leave it collapsed and only ask for attention.
 */
export function onArrival(
  state: DockState,
  { channelId, direct, mentionsMe }: { channelId: string; direct: boolean; mentionsMe: boolean },
): DockState {
  return change(state, channelId, (p) => {
    if (!p.collapsed) return p
    if (direct || mentionsMe) return expanded(p)
    return { ...p, attention: (p.attention ?? 0) + 1 }
  })
}

/** Stored popups, without the passing effects; anything malformed is dropped. */
export function parseDock(raw: unknown): DockState {
  if (!Array.isArray(raw)) return EMPTY
  const seen = new Set<string>()
  const popups: DockPopup[] = []
  for (const p of raw as Partial<DockPopup>[]) {
    if (typeof p !== "object" || p === null) continue
    if (typeof p.channelId !== "string" || typeof p.collapsed !== "boolean") continue
    if (seen.has(p.channelId)) continue
    seen.add(p.channelId)
    popups.push({ channelId: p.channelId, collapsed: p.collapsed })
  }
  return popups
}

/** The chat page (and its conversations), where the dock steps aside. */
export const isChatPath = (pathname: string) => /^\/w\/[^/]+\/chat(\/|$)/.test(pathname)

// The store, one state per workspace.

const states = new Map<string, DockState>()
const listeners = new Set<() => void>()
const storageKey = (workspaceId: string) => `intesa-chat-dock:${workspaceId}`

function read(workspaceId: string): DockState {
  let state = states.get(workspaceId)
  if (state) return state
  try {
    state = parseDock(JSON.parse(localStorage.getItem(storageKey(workspaceId)) ?? "null"))
  } catch {
    state = EMPTY
  }
  states.set(workspaceId, state)
  return state
}

function update(workspaceId: string, fn: (state: DockState) => DockState) {
  const before = read(workspaceId)
  const after = fn(before)
  if (after === before) return
  states.set(workspaceId, after)
  try {
    const stored = after.map(({ channelId, collapsed }) => ({ channelId, collapsed }))
    if (stored.length) localStorage.setItem(storageKey(workspaceId), JSON.stringify(stored))
    else localStorage.removeItem(storageKey(workspaceId))
  } catch {}
  for (const l of listeners) l()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useDock(workspaceId: string): DockState {
  return useSyncExternalStore(
    subscribe,
    () => read(workspaceId),
    () => EMPTY,
  )
}

export const dock = {
  get: read,
  open: (workspaceId: string, channelId: string, opts: { focus?: boolean } = {}) =>
    update(workspaceId, (s) =>
      openPopup(s, channelId, { ...opts, max: dockCapacity(window.innerWidth) }),
    ),
  collapse: (workspaceId: string, channelId: string) =>
    update(workspaceId, (s) => collapsePopup(s, channelId)),
  expand: (workspaceId: string, channelId: string) =>
    update(workspaceId, (s) => expandPopup(s, channelId)),
  toggle: (workspaceId: string, channelId: string) =>
    update(workspaceId, (s) => togglePopup(s, channelId)),
  close: (workspaceId: string, channelId: string) =>
    update(workspaceId, (s) => closePopup(s, channelId)),
  arrive: (workspaceId: string, arrival: Parameters<typeof onArrival>[1]) =>
    update(workspaceId, (s) => onArrival(s, arrival)),
}
