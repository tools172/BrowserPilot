import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { ChatMessage, Session, SessionSummary } from '@shared/types'
import { sessionsDir } from '../config/profilePaths'
import { newId } from '../util/ids'

/** 一个会话一个文件；扩展名同时用来过滤目录里的临时文件/备份。 */
const SESSION_FILE_EXT = '.json'

/** 旧版本把所有会话放在 `<userData>/sessions.json`。 */
const LEGACY_SESSIONS_FILE = 'sessions.json'

const SAVE_DEBOUNCE_MS = 400

/**
 * Session index backed by one JSON file per session (`sessions/<id>.json`).
 *
 * Mutations are cheap; only the sessions touched since the last flush are
 * rewritten, and the write is debounced so that a streaming assistant message
 * does not cause one disk write per token.
 */
export class SessionStore {
  private readonly dir: string
  private readonly legacyFile: string
  private readonly sessions = new Map<string, Session>()
  private readonly dirty = new Set<string>()
  private readonly removed = new Set<string>()
  private saveTimer: NodeJS.Timeout | null = null

  constructor(profileDir = app.getPath('userData')) {
    this.dir = sessionsDir(profileDir)
    this.legacyFile = join(profileDir, LEGACY_SESSIONS_FILE)
  }

  /** `<profile>/sessions`（设置面板与启动日志会显示它）。 */
  get directory(): string {
    return this.dir
  }

  async load(): Promise<void> {
    this.sessions.clear()
    this.dirty.clear()
    this.removed.clear()

    await mkdir(this.dir, { recursive: true }).catch(() => undefined)
    for (const file of await listSessionFiles(this.dir)) {
      const parsed = await readJson(join(this.dir, file))
      for (const session of coerceSessions(parsed)) this.sessions.set(session.id, session)
    }

    await this.importLegacyFile()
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
    this.markDirty(session.id)
    return session
  }

  rename(id: string, title: string): Session | undefined {
    const session = this.sessions.get(id)
    if (!session) return undefined
    session.title = title.trim() || session.title
    session.updatedAt = Date.now()
    this.markDirty(id)
    return session
  }

  remove(id: string): void {
    if (!this.sessions.delete(id)) return
    this.dirty.delete(id)
    this.removed.add(id)
    this.scheduleSave()
  }

  appendMessage(sessionId: string, message: ChatMessage): Session | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    session.messages.push(message)
    session.updatedAt = Date.now()
    this.markDirty(sessionId)
    return session
  }

  /** Drops every message after (and including) `messageId` — used by retries. */
  truncateFrom(sessionId: string, messageId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    const index = session.messages.findIndex((m) => m.id === messageId)
    if (index >= 0) {
      session.messages = session.messages.slice(0, index)
      this.markDirty(sessionId)
    }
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
    this.markDirty(sessionId)
    return title
  }

  /** Writes every pending change immediately (turn end, app quit). */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    const pending = [...this.dirty]
    const gone = [...this.removed]
    this.dirty.clear()
    this.removed.clear()

    try {
      await mkdir(this.dir, { recursive: true })
      await Promise.all([
        ...pending.flatMap((id) => {
          const session = this.sessions.get(id)
          return session ? [writeJson(join(this.dir, fileNameFor(id)), session)] : []
        }),
        ...gone.map((id) => rm(join(this.dir, fileNameFor(id)), { force: true }))
      ])
    } catch (error) {
      // 落盘失败时把脏标记放回去，下一次 flush（done / 退出）还会再试。
      for (const id of pending) this.dirty.add(id)
      for (const id of gone) this.removed.add(id)
      console.warn(`[sessions] 保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 早期版本只有一个 `sessions.json`：首次启动时把里面的会话拆成
   * `sessions/<id>.json`，旧文件改名为 `sessions.json.bak` 留底。
   */
  private async importLegacyFile(): Promise<void> {
    const parsed = await readJson(this.legacyFile)
    if (parsed === undefined) return

    const imported: string[] = []
    for (const session of coerceSessions(parsed)) {
      if (this.sessions.has(session.id)) continue
      this.sessions.set(session.id, session)
      imported.push(session.id)
    }

    await rename(this.legacyFile, `${this.legacyFile}.bak`).catch(() => undefined)

    if (imported.length > 0) {
      for (const id of imported) this.dirty.add(id)
      await this.flush()
      console.log(`[sessions] 已把 sessions.json 拆成 ${imported.length} 个文件（目录 ${this.dir}）`)
    }
  }

  private markDirty(id: string): void {
    this.removed.delete(id)
    this.dirty.add(id)
    this.scheduleSave()
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, SAVE_DEBOUNCE_MS)
  }
}

async function listSessionFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(SESSION_FILE_EXT))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function fileNameFor(id: string): string {
  // 现有 id 形如 `s_<uuid>`；仍然清洗一次，避免手工改过的 id 逃出 sessions 目录。
  return `${id.replace(/[^A-Za-z0-9._-]/g, '_')}${SESSION_FILE_EXT}`
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/** 原子写：先写 `.tmp` 再 rename，崩溃不会留下半个 JSON。 */
async function writeJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await rename(tmp, path)
}

/** 接受单个会话、旧版 `{ sessions: [...] }` 聚合文件，或它们的数组。 */
function coerceSessions(value: unknown): Session[] {
  const candidates = Array.isArray(value)
    ? value
    : isRecord(value)
      ? Array.isArray(value['sessions'])
        ? (value['sessions'] as unknown[])
        : [value]
      : []

  const sessions: Session[] = []
  for (const candidate of candidates) {
    const session = coerceSession(candidate)
    if (session) sessions.push(session)
  }
  return sessions
}

function coerceSession(value: unknown): Session | null {
  if (!isRecord(value)) return null
  const id = value['id']
  if (typeof id !== 'string' || id.length === 0) return null

  const now = Date.now()
  const title = value['title']
  const createdAt = value['createdAt']
  const updatedAt = value['updatedAt']
  const messages = value['messages']

  return {
    id,
    title: typeof title === 'string' ? title : 'New chat',
    createdAt: typeof createdAt === 'number' ? createdAt : now,
    updatedAt: typeof updatedAt === 'number' ? updatedAt : now,
    messages: Array.isArray(messages) ? (messages as ChatMessage[]) : []
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
