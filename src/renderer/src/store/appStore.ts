import { create } from 'zustand'
import type {
  AgentStatus,
  AppInfo,
  AppSettings,
  BackendOption,
  BrowserCommand,
  BrowserState,
  ChatMessage,
  ChatStreamEvent,
  DownloadInfo,
  SessionSummary
} from '@shared/types'
import { loadLayoutPrefs, saveLayoutPrefs } from './layout'

const IDLE: AgentStatus = { phase: 'idle', text: '' }
const INITIAL_LAYOUT = loadLayoutPrefs()
const EMPTY_BROWSER: BrowserState = {
  backend: 'webview',
  tabs: [],
  activeTabId: null,
  statusText: '',
  fileChooser: null
}

interface AppStore {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings | null
  backends: BackendOption[]

  sessions: SessionSummary[]
  activeSessionId: string | null
  messages: ChatMessage[]

  status: AgentStatus
  streaming: boolean
  error: string | null

  browser: BrowserState
  /** Files the embedded browser is downloading / has downloaded. */
  downloads: DownloadInfo[]
  settingsOpen: boolean

  /** 左侧会话栏是否折叠成窄条。 */
  sidebarCollapsed: boolean
  /** 右侧浏览器是否折叠成窄条（折叠时只隐藏 UI，webview 保持存活）。 */
  browserCollapsed: boolean
  /** 右侧浏览器是否铺满整个窗口（临时隐藏左侧与会话区）。 */
  browserMaximized: boolean
  /** 左栏宽度（px）：折叠时保留，展开后恢复。 */
  sidebarWidth: number
  /** 右栏宽度（px）：折叠时保留，展开后恢复。 */
  browserWidth: number

  init(): Promise<void>
  refreshSessions(): Promise<void>
  openSession(id: string): Promise<void>
  newSession(): Promise<void>
  deleteSession(id: string): Promise<void>
  renameSession(id: string, title: string): Promise<void>

  send(text: string): void
  abort(): void
  dismissError(): void

  toggleSidebar(): void
  toggleBrowserCollapsed(): void
  toggleBrowserMaximized(): void
  setSidebarWidth(width: number): void
  setBrowserWidth(width: number): void
  /** 把当前宽度写进 localStorage（拖动结束 / 恢复默认时调用）。 */
  persistLayout(): void

  setSettingsOpen(open: boolean): void
  saveSettings(next: AppSettings): Promise<void>

  browserCommand(command: BrowserCommand): void
  chooseFile(tabId?: string): void
  cancelFileChooser(tabId?: string): void
  cancelDownload(id: string): void
  resumeDownload(id: string): void
  dismissDownload(id: string): void
  openDownload(id: string): Promise<void>
  revealDownload(id: string): void
  saveAsDownload(id: string): Promise<void>
  openDownloadsFolder(): void
  handleChatEvent(event: ChatStreamEvent): void
}

export const useAppStore = create<AppStore>()((set, get) => ({
  ready: false,
  info: null,
  settings: null,
  backends: [],

  sessions: [],
  activeSessionId: null,
  messages: [],

  status: IDLE,
  streaming: false,
  error: null,

  browser: EMPTY_BROWSER,
  downloads: [],
  settingsOpen: false,

  sidebarCollapsed: false,
  browserCollapsed: false,
  browserMaximized: false,
  sidebarWidth: INITIAL_LAYOUT.sidebarWidth,
  browserWidth: INITIAL_LAYOUT.browserWidth,

  async init() {
    if (get().ready) return

    const [settings, sessions, browser, backends, info, downloads] = await Promise.all([
      window.api.settings.get(),
      window.api.sessions.list(),
      window.api.browser.getState(),
      window.api.browser.availableBackends(),
      window.api.app.info(),
      window.api.downloads.list()
    ])

    window.api.chat.onEvent((event) => get().handleChatEvent(event))
    window.api.browser.onState((state) => set({ browser: state }))
    window.api.downloads.onChanged((items) => set({ downloads: items }))

    set({ settings, sessions, browser, downloads, backends, info, ready: true })

    if (sessions.length > 0) await get().openSession(sessions[0].id)
    else await get().newSession()
  },

  async refreshSessions() {
    set({ sessions: await window.api.sessions.list() })
  },

  async openSession(id) {
    const session = await window.api.sessions.get(id)
    set({
      activeSessionId: id,
      messages: session?.messages ?? [],
      error: null,
      streaming: false,
      status: IDLE
    })
  },

  async newSession() {
    const session = await window.api.sessions.create()
    await get().refreshSessions()
    await get().openSession(session.id)
  },

  async deleteSession(id) {
    await window.api.sessions.remove(id)
    await get().refreshSessions()

    if (get().activeSessionId !== id) return
    const remaining = get().sessions
    if (remaining.length > 0) await get().openSession(remaining[0].id)
    else await get().newSession()
  },

  async renameSession(id, title) {
    await window.api.sessions.rename(id, title)
    await get().refreshSessions()
  },

  send(text) {
    const sessionId = get().activeSessionId
    const trimmed = text.trim()
    if (!sessionId || !trimmed || get().streaming) return

    set({ streaming: true, error: null, status: { phase: 'thinking', text: '正在连接模型…' } })
    window.api.chat.send(sessionId, trimmed).catch((error: unknown) => {
      set({
        streaming: false,
        status: IDLE,
        error: error instanceof Error ? error.message : String(error)
      })
    })
  },

  abort() {
    const sessionId = get().activeSessionId
    if (sessionId) void window.api.chat.abort(sessionId)
  },

  dismissError() {
    set({ error: null })
  },

  toggleSidebar() {
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }))
  },

  toggleBrowserCollapsed() {
    set((state) => ({ browserCollapsed: !state.browserCollapsed }))
  },

  toggleBrowserMaximized() {
    // 铺满时顺带展开，避免出现"铺满了但仍是折叠态"的矛盾状态。
    set((state) => ({ browserMaximized: !state.browserMaximized, browserCollapsed: false }))
  },

  setSidebarWidth(width) {
    set({ sidebarWidth: width })
  },

  setBrowserWidth(width) {
    set({ browserWidth: width })
  },

  persistLayout() {
    const { sidebarWidth, browserWidth } = get()
    saveLayoutPrefs({ sidebarWidth, browserWidth })
  },

  setSettingsOpen(open) {
    set({ settingsOpen: open })
  },

  async saveSettings(next) {
    const saved = await window.api.settings.save(next)
    set({ settings: saved })
  },

  browserCommand(command) {
    window.api.browser.command(command).catch((error: unknown) => {
      set({ error: error instanceof Error ? error.message : String(error) })
    })
  },

  chooseFile(tabId) {
    window.api.browser
      .chooseFile(tabId)
      .then((result) => {
        if (!result.ok && !result.cancelled) {
          set({ error: result.error ?? 'file selection failed' })
        }
      })
      .catch((error: unknown) => {
        set({ error: error instanceof Error ? error.message : String(error) })
      })
  },

  cancelFileChooser(tabId) {
    window.api.browser.cancelFileChooser(tabId).catch((error: unknown) => {
      set({ error: error instanceof Error ? error.message : String(error) })
    })
  },

  cancelDownload(id) {
    window.api.downloads.cancel(id).catch(() => undefined)
  },

  resumeDownload(id) {
    window.api.downloads.resume(id).catch((error: unknown) => {
      set({ error: error instanceof Error ? error.message : String(error) })
    })
  },

  dismissDownload(id) {
    window.api.downloads.dismiss(id).catch(() => undefined)
  },

  async openDownload(id) {
    try {
      await window.api.downloads.open(id)
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
  },

  revealDownload(id) {
    window.api.downloads.showInFolder(id).catch((error: unknown) => {
      set({ error: error instanceof Error ? error.message : String(error) })
    })
  },

  async saveAsDownload(id) {
    try {
      await window.api.downloads.saveAs(id)
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
  },

  openDownloadsFolder() {
    window.api.downloads.openFolder().catch((error: unknown) => {
      set({ error: error instanceof Error ? error.message : String(error) })
    })
  },

  handleChatEvent(event) {
    if (event.sessionId !== get().activeSessionId) {
      if (event.type === 'done') void get().refreshSessions()
      return
    }

    switch (event.type) {
      case 'message': {
        const messages = get().messages
        const exists = messages.some((message) => message.id === event.message.id)
        set({
          messages: exists
            ? messages.map((message) => (message.id === event.message.id ? event.message : message))
            : [...messages, event.message]
        })
        break
      }
      case 'delta':
        set({
          messages: get().messages.map((message) =>
            message.id === event.messageId
              ? { ...message, content: message.content + event.text }
              : message
          )
        })
        break
      case 'status':
        // 主进程也可能主动起一轮（例如用户选完文件后的 [应用事件]）；
        // 这时渲染层没有走过 send()，要靠状态事件把 streaming 打开。
        set({ status: event.status, streaming: event.status.phase !== 'idle' })
        break
      case 'session-title':
        set({
          sessions: get().sessions.map((session) =>
            session.id === event.sessionId ? { ...session, title: event.title } : session
          )
        })
        break
      case 'error':
        set({ error: event.error, streaming: false, status: IDLE })
        break
      case 'done':
        set({ streaming: false, status: IDLE })
        void get().refreshSessions()
        break
    }
  }
}))
