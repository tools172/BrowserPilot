import { join } from 'node:path'
import { app } from 'electron'
import type { ChatMessage, Session, SessionSummary } from '@shared/types'
import { JsonFileStore } from '../util/JsonFileStore'
import { newId } from '../util/ids'

interface SessionsFile {
  sessions: Session[]
}

const EMPTY: SessionsFile = { sessions: [] }

/**
 * In-memory session index backed by `sessions.json`.
 *
 * Mutations are cheap; the file is written with a small debounce so that a
 * streaming assistant message does not cause one disk write per token.
 */
export class SessionStore {
  private readonly store: JsonFileStore<SessionsFile>
  private readonly sessions = new Map<string, Session>()
  private saveTimer: NodeJS.Timeout | null = null

  constructor(baseDir = app.getPath('userData')) {
    this.store = new JsonFileStore<SessionsFile>(join(baseDir, 'sessions.json'), EMPTY)
  }

  async load(): Promise<void> {
    const data = await this.store.read()
    this.sessions.clear()
    for (const session of data.sessions ?? []) {
      if (session?.id) this.sessions.set(session.id, session)
    }
  }

  list(): SessionSummary[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        messageCount: s.messages.length
      }))
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id)
  }

  create(title = 'New chat'): Session {
    const now = Date.now()
    const session: Session = { id: newId('s'), title, createdAt: now, updatedAt: now, messages: [] }
    this.sessions.set(session.id, session)
    this.scheduleSave()
    return session
  }

  rename(id: string, title: string): Session | undefined {
    const session = this.sessions.get(id)
    if (!session) return undefined
    session.title = title.trim() || session.title
    session.updatedAt = Date.now()
    this.scheduleSave()
    return session
  }

  remove(id: string): void {
    if (this.sessions.delete(id)) this.scheduleSave()
  }

  appendMessage(sessionId: string, message: ChatMessage): Session | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    session.messages.push(message)
    session.updatedAt = Date.now()
    this.scheduleSave()
    return session
  }

  /** Drops every message after (and including) `messageId` — used by retries. */
  truncateFrom(sessionId: string, messageId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    const index = session.messages.findIndex((m) => m.id === messageId)
    if (index >= 0) session.messages = session.messages.slice(0, index)
  }

  /** Auto-derives a readable title from the first user message. */
  ensureTitle(sessionId: string, fallback: string): string | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    if (session.title && session.title !== 'New chat') return session.title
    const firstUser = session.messages.find((m) => m.role === 'user')
    const source = firstUser?.content ?? fallback
    const title = source.replace(/\s+/g, ' ').trim().slice(0, 40) || 'New chat'
    session.title = title
    this.scheduleSave()
    return title
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    await this.store.write({ sessions: [...this.sessions.values()] })
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.store.write({ sessions: [...this.sessions.values()] }).catch(() => undefined)
    }, 400)
  }
}
