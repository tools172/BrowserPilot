/**
 * Domain types shared by the main process, the preload bridge and the renderer.
 * Nothing in this file may import Electron or Node APIs: it is bundled into all
 * three layers.
 */

/* -------------------------------------------------------------------------- */
/* Embedded browser                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Selectable browser backends. The *interface* is `IBrowserBackend` in the main
 * process; the value below is only the persisted identifier, so a future
 * `WebContentsView` implementation can be switched on at runtime via settings.
 */
export type BrowserBackendKind = 'webview' | 'webcontentsview'

export interface BrowserTabInfo {
  id: string
  url: string
  title: string
  faviconUrl: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** True once the tab's web contents is alive and wired to the backend. */
  ready: boolean
  error: string | null
}

/**
 * A file chooser the page opened that the app is holding open.
 *
 * The native Chromium dialog is intercepted (see `FileChooserBroker`), so the
 * page waits while the app/agent decides what to do: attach a known path, let
 * the user pick one, or cancel. Surfaced to the UI as a banner and to the agent
 * as a `browser_state` / tool-result signal.
 */
export interface FileChooserInfo {
  tabId: string
  /** The input's `accept` attribute ("" when the page did not set one). */
  accept: string
  multiple: boolean
  /** False for choosers without a file input (File System Access API): the user must pick in the page. */
  fillable: boolean
  /** Epoch ms when the page requested the chooser. */
  openedAt: number
}

/** Result of the app-owned "choose a file" dialog. */
export interface ChooseFileResult {
  ok: boolean
  cancelled: boolean
  files: string[]
  error?: string
}

/** Full browser state pushed from the main process to the renderer. */
export interface BrowserState {
  backend: BrowserBackendKind
  tabs: BrowserTabInfo[]
  activeTabId: string | null
  /** Hovered link / loading text shown in the browser status bar. */
  statusText: string
  /** Waiting file chooser of the active tab, or null when none is open. */
  fileChooser: FileChooserInfo | null
}

/** Commands issued by the UI chrome (tabs, address bar, nav buttons). */
export type BrowserCommand =
  | { type: 'new-tab'; url?: string }
  | { type: 'close-tab'; tabId: string }
  | { type: 'activate-tab'; tabId: string }
  | { type: 'navigate'; url: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'stop' }

/** Which slice of the embedded browser's site data a maintenance action clears. */
export type BrowserDataScope = 'cache' | 'cookies' | 'all'

/** Lifecycle of a file download started from the embedded browser. */
export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadInfo {
  id: string
  /** File name suggested by the server / page. */
  filename: string
  /** Absolute path the download is written to (the app saves under Downloads). */
  savePath: string
  url: string
  state: DownloadState
  receivedBytes: number
  /** 0 when the server did not report a size (progress is indeterminate). */
  totalBytes: number
  /** Current speed in bytes per second; 0 unless progressing. */
  bytesPerSecond: number
  startedAt: number
  /** Whether an interrupted download can be resumed (`item.canResume()`). */
  canResume: boolean
  /** Human-readable reason for 'interrupted'. */
  error?: string
}

/** Rect in CSS pixels, relative to the browser panel viewport. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/* -------------------------------------------------------------------------- */
/* Chat / sessions                                                             */
/* -------------------------------------------------------------------------- */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ChatToolCall {
  id: string
  name: string
  /** Raw JSON string as streamed by the model. */
  arguments: string
}

export interface ChatMessage {
  id: string
  role: ChatRole
  content: string
  /** Assistant messages only: tool calls requested in this turn. */
  toolCalls?: ChatToolCall[]
  /** Tool messages only. */
  toolCallId?: string
  toolName?: string
  createdAt: number
  /** Set when the message could not be produced / the request was aborted. */
  error?: string
}

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: ChatMessage[]
}

export interface SessionSummary {
  id: string
  title: string
  updatedAt: number
  messageCount: number
}

/* -------------------------------------------------------------------------- */
/* Agent stream                                                                */
/* -------------------------------------------------------------------------- */

export type AgentPhase = 'idle' | 'thinking' | 'tools'

export interface AgentStatus {
  phase: AgentPhase
  text: string
}

/**
 * Events streamed from the agent runtime to the renderer while a turn runs.
 * `message` is an upsert keyed by id; `delta` appends to an assistant message.
 */
export type ChatStreamEvent =
  | { type: 'message'; sessionId: string; message: ChatMessage }
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'status'; sessionId: string; status: AgentStatus }
  | { type: 'session-title'; sessionId: string; title: string }
  | { type: 'error'; sessionId: string; error: string }
  | { type: 'done'; sessionId: string }

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export interface LlmSettings {
  /** OpenAI compatible base url, e.g. https://api.deepseek.com（客户端会补 /chat/completions） */
  baseUrl: string
  apiKey: string
  modelId: string
  temperature: number
  maxTokens: number
}

export interface BrowserSettings {
  backend: BrowserBackendKind
  /** URL opened by a fresh tab. */
  homeUrl: string
}

/**
 * Per-turn budget of the agent loop. One user message starts a fresh budget;
 * the turn stops as soon as any of these is exhausted, and the chat gets a
 * system note telling the user which limit was hit. `0` disables a limit.
 *
 * `maxSteps` is a last-resort loop guard: a model that keeps calling tools
 * without spending tokens (or with a disabled token budget) would otherwise
 * never stop.
 */
export interface AgentBudget {
  /** Estimated tokens (prompt + completion) one turn may consume. */
  maxTokens: number
  /** Wall-clock time one turn may run, in milliseconds. */
  maxDurationMs: number
  /** Hard cap on model round-trips inside one turn. */
  maxSteps: number
}

export interface AppSettings {
  llm: LlmSettings
  browser: BrowserSettings
  agent: AgentBudget
}

export interface LlmProbeResult {
  ok: boolean
  message: string
  latencyMs?: number
}

export interface AppInfo {
  version: string
  electron: string
  platform: string
  /** Path of `settings.json` (the config file). */
  configPath: string
  /** Directory holding one JSON file per chat session (`sessions/`). */
  sessionsPath: string
  /** Directory holding Chromium's web cache / cookies / local storage (`web_cache/`). */
  cachePath: string
  /** Chrome DevTools Protocol port, or null when the endpoint is disabled. */
  cdpPort: number | null
}

export interface BackendOption {
  kind: BrowserBackendKind
  label: string
  supported: boolean
}

/* -------------------------------------------------------------------------- */
/* Preload bridge (`window.api`)                                               */
/* -------------------------------------------------------------------------- */

export interface RendererApi {
  app: {
    info(): Promise<AppInfo>
    openExternal(url: string): Promise<void>
  }
  settings: {
    get(): Promise<AppSettings>
    save(next: AppSettings): Promise<AppSettings>
    probeLlm(llm: LlmSettings): Promise<LlmProbeResult>
  }
  sessions: {
    list(): Promise<SessionSummary[]>
    get(id: string): Promise<Session | null>
    create(): Promise<Session>
    remove(id: string): Promise<void>
    rename(id: string, title: string): Promise<void>
  }
  chat: {
    send(sessionId: string, text: string): Promise<void>
    abort(sessionId: string): Promise<void>
    onEvent(listener: (event: ChatStreamEvent) => void): () => void
  }
  browser: {
    getState(): Promise<BrowserState>
    availableBackends(): Promise<BackendOption[]>
    command(command: BrowserCommand): Promise<void>
    /** Clears cache / cookies / all site data of the embedded browser partition. */
    clearData(scope: BrowserDataScope): Promise<void>
    /** Tells the main process which guest `webContents` a `<webview>` mounted. */
    attach(tabId: string, guestId: number): void
    /** Reports the browser panel viewport (used by native backends). */
    reportBounds(rect: Rect): void
    /** Opens the app-owned file dialog for a waiting chooser and attaches the selection. */
    chooseFile(tabId?: string): Promise<ChooseFileResult>
    /** Dismisses a waiting chooser without picking a file. */
    cancelFileChooser(tabId?: string): Promise<void>
    onState(listener: (state: BrowserState) => void): () => void
  }
  downloads: {
    list(): Promise<DownloadInfo[]>
    cancel(id: string): Promise<void>
    /** Resumes an interrupted download when the server supports ranges. */
    resume(id: string): Promise<void>
    /** Opens the finished file with the system default application. */
    open(id: string): Promise<void>
    /** Reveals the finished file in the system file manager. */
    showInFolder(id: string): Promise<void>
    /** Asks for a target path and copies the finished file there. */
    saveAs(id: string): Promise<void>
    /** Opens the system "Downloads" folder. */
    openFolder(): Promise<void>
    /** Removes a finished item from the download list. */
    dismiss(id: string): Promise<void>
    onChanged(listener: (items: DownloadInfo[]) => void): () => void
  }
}
