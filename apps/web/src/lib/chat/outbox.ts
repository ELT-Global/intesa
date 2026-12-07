import type { QueryClient } from "@tanstack/react-query"
import { ApiError } from "../api"
import { type ChatAttachment, chatApi } from "./api"
import { attachmentExists } from "./attachments"
import { applyCreated } from "./cache"
import { isAttachment } from "./drafts"

// Messages on their way to the server. Each carries a clientId chosen here, and the server
// returns the first message for a clientId it has already seen, so sending again is always
// safe. Entries are kept in localStorage until the server has the message, so neither a lost
// connection nor a reload loses what someone wrote.

export type OutboxEntry = {
  clientId: string
  // Who wrote it: a browser shared by two accounts never sends one's messages as the other.
  userId: string
  channelId: string
  workspaceId: string
  body: string
  /**
   * Files uploaded for it beforehand: their ids go with the message, and the rest is what the
   * pending copy shows until the server has it.
   */
  attachments: ChatAttachment[]
  createdAt: string
  /** sending: in flight; failed: will be retried; rejected: the server refused it. */
  state: "sending" | "failed" | "rejected"
  error?: string
}

const KEY = "intesa-chat-outbox"
const MAX = 200

let entries: OutboxEntry[] | null = null
const listeners = new Set<() => void>()
const inFlight = new Set<string>()

const isEntry = (v: unknown): v is OutboxEntry => {
  const e = v as OutboxEntry
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.clientId === "string" &&
    typeof e.userId === "string" &&
    typeof e.channelId === "string" &&
    typeof e.workspaceId === "string" &&
    typeof e.body === "string" &&
    typeof e.createdAt === "string"
  )
}

/** Stored entries, ready to send again. */
export function parseOutbox(raw: unknown): OutboxEntry[] {
  if (!Array.isArray(raw)) return []
  return (
    raw
      .filter(isEntry)
      .slice(-MAX)
      // Whatever was in flight when the page went away did not get an answer; send it again.
      .map((e) => ({
        ...e,
        attachments: Array.isArray(e.attachments) ? e.attachments.filter(isAttachment) : [],
        state: e.state === "rejected" ? e.state : ("failed" as const),
      }))
  )
}

function load(): OutboxEntry[] {
  if (entries) return entries
  entries = []
  try {
    entries = parseOutbox(JSON.parse(localStorage.getItem(KEY) ?? "[]"))
  } catch {}
  return entries
}

function save(next: OutboxEntry[]) {
  entries = next
  try {
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next))
    else localStorage.removeItem(KEY)
  } catch {}
  for (const l of listeners) l()
}

export function subscribeOutbox(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function outboxSnapshot(): OutboxEntry[] {
  return typeof window === "undefined" ? [] : load()
}

const update = (clientId: string, patch: Partial<OutboxEntry>) =>
  save(load().map((e) => (e.clientId === clientId ? { ...e, ...patch } : e)))

export function discardOutbox(clientId: string) {
  if (load().some((e) => e.clientId === clientId)) {
    save(load().filter((e) => e.clientId !== clientId))
  }
}

/** crypto.randomUUID needs a secure context; plain-http LAN addresses do not have one. */
export function newClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
}

// Network failures, server errors, timeouts and a lapsed session are worth retrying; anything
// else is the server saying no.
const retryable = (err: unknown) =>
  !(err instanceof ApiError) || err.status >= 500 || [401, 408, 429].includes(err.status)

// Where notes about a message's files go (the page's notice region); set by the chat provider.
let notice: (message: string) => void = () => {}
export function setOutboxNotice(fn: (message: string) => void) {
  notice = fn
}

/**
 * The entry without the files that are gone, and a note naming them; null when none are
 * missing. An entry left with neither text nor files cannot be sent.
 */
export function withoutMissing(
  entry: OutboxEntry,
  missingIds: ReadonlySet<string>,
): { entry: OutboxEntry; note: string; empty: boolean } | null {
  const missing = entry.attachments.filter((a) => missingIds.has(a.id))
  const [first] = missing
  if (!first) return null
  const attachments = entry.attachments.filter((a) => !missingIds.has(a.id))
  const names = missing.length > 1 ? `${first.name} and ${missing.length - 1} more` : first.name
  const verb = missing.length > 1 ? "are" : "is"
  return {
    entry: { ...entry, attachments },
    note: `${names} ${verb} no longer uploaded; sending the message without ${missing.length > 1 ? "them" : "it"}.`,
    empty: !entry.body.trim() && attachments.length === 0,
  }
}

async function deliver(qc: QueryClient, entry: OutboxEntry, meId: string): Promise<void> {
  if (inFlight.has(entry.clientId)) return
  inFlight.add(entry.clientId)
  update(entry.clientId, { state: "sending", error: undefined })
  let again: OutboxEntry | null = null
  try {
    const message = await chatApi.send(
      entry.channelId,
      entry.body,
      entry.clientId,
      entry.attachments.map((a) => a.id),
    )
    applyCreated(qc, entry.workspaceId, message, { meId, reading: true })
    discardOutbox(entry.clientId)
  } catch (err) {
    if (retryable(err)) update(entry.clientId, { state: "failed" })
    else {
      // Unsent uploads are removed after a day, so a message kept that long (in a draft or
      // here) can name files that are gone. Send it without them, and say so.
      const gone = new Set<string>()
      if (entry.attachments.length) {
        const exists = await Promise.all(entry.attachments.map(attachmentExists))
        for (const [i, a] of entry.attachments.entries()) if (!exists[i]) gone.add(a.id)
      }
      const fixed = withoutMissing(entry, gone)
      if (fixed && !fixed.empty) {
        update(entry.clientId, { attachments: fixed.entry.attachments })
        notice(fixed.note)
        again = fixed.entry
      } else if (fixed) {
        update(entry.clientId, {
          attachments: fixed.entry.attachments,
          state: "rejected",
          error: "its files are no longer uploaded",
        })
      } else update(entry.clientId, { state: "rejected", error: (err as Error).message })
    }
  } finally {
    inFlight.delete(entry.clientId)
  }
  if (again) await deliver(qc, again, meId)
}

/** A new entry for the outbox. */
export function newEntry(
  meId: string,
  input: { channelId: string; workspaceId: string; body: string; attachments?: ChatAttachment[] },
  clientId: string = newClientId(),
  now: Date = new Date(),
): OutboxEntry {
  return {
    ...input,
    attachments: input.attachments ?? [],
    userId: meId,
    clientId,
    createdAt: now.toISOString(),
    state: "sending",
  }
}

/** Queues a message and sends it; returns its clientId. */
export function enqueue(
  qc: QueryClient,
  meId: string,
  input: { channelId: string; workspaceId: string; body: string; attachments?: ChatAttachment[] },
): string {
  const entry = newEntry(meId, input)
  save([...load(), entry].slice(-MAX))
  void deliver(qc, entry, meId)
  return entry.clientId
}

export function retryOutbox(qc: QueryClient, meId: string, clientId: string) {
  const entry = load().find((e) => e.clientId === clientId && e.userId === meId)
  if (entry) void deliver(qc, entry, meId)
}

/** Sends everything still waiting, oldest first, one at a time so order is kept. */
export async function flushOutbox(qc: QueryClient, meId: string) {
  const waiting = load().filter((e) => e.state === "failed" && e.userId === meId)
  for (const entry of waiting) {
    await deliver(qc, entry, meId)
  }
}

/** The socket delivered our own message (perhaps sent from before a reload): drop its entry. */
export function settleOutbox(clientId: string | null) {
  if (clientId) discardOutbox(clientId)
}
