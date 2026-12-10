import { app, BrowserWindow, session } from 'electron'
import { IPC } from '@shared/channels'
import { BROWSER_PARTITION } from '@shared/defaults'
import { AgentRunner } from './agent/AgentRunner'
import { BrowserToolkit } from './agent/tools/BrowserToolkit'
import { ToolRegistry } from './agent/tools/ToolRegistry'
import { BrowserService } from './browser/BrowserService'
import { enableCdp } from './config/cdp'
import { SettingsStore } from './config/SettingsStore'
import { configureUserData } from './config/userData'
import { DownloadService } from './downloads/DownloadService'
import { registerIpcHandlers } from './ipc/registerIpcHandlers'
import { resolveTransportKind } from './llm/httpTransport'
import { applySecurityPolicies, hardenBrowserSession } from './security'
import { SessionStore } from './sessions/SessionStore'
import { MainWindow } from './window/MainWindow'

// 必须在任何 Store 构造之前执行：`MY_AGENT_USER_DATA` 可以把整个 profile 指到临时目录。
const userData = configureUserData()

/**
 * Composition root: builds the object graph once, wires the layers together and
 * keeps every dependency pointing inwards (UI -> services -> backends).
 */
class Application {
  private readonly mainWindow = new MainWindow()
  private readonly settings = new SettingsStore()
  private readonly sessions = new SessionStore(userData.dir)
  private readonly downloads = new DownloadService()
  private readonly browser = new BrowserService(this.settings)
  private readonly tools = new ToolRegistry()
  private readonly runner: AgentRunner
  private readonly cdpPort: number | null

  constructor() {
    // Must run before `app.ready`; exposes http://127.0.0.1:9333/json/list.
    this.cdpPort = enableCdp()
    if (this.cdpPort) console.log(`[cdp] DevTools Protocol listening on 127.0.0.1:${this.cdpPort}`)

    this.tools.register(...new BrowserToolkit(this.browser).tools())
    this.runner = new AgentRunner({
      settings: this.settings,
      sessions: this.sessions,
      browser: this.browser,
      tools: this.tools,
      emit: (event) => this.sendToRenderer(IPC.chat.event, event)
    })
    // User-picked files are an app event: resume the agent without an extra message.
    this.browser.onUserFileChosen(({ tabId, files }) => {
      this.runner.notifyUserFileChosen(tabId, files)
    })
  }

  async start(): Promise<void> {
    app.setAppUserModelId('com.browserpilot.app')
    applySecurityPolicies()

    await app.whenReady()
    const window = this.mainWindow.create()
    const browserSession = session.fromPartition(BROWSER_PARTITION)
    // Deny camera/mic/geolocation/notifications… before any page can ask.
    hardenBrowserSession(browserSession)
    // 下载事件挂在浏览器分区上：webview 与 WebContentsView 共用同一个 session。
    this.downloads.attach(browserSession)

    await this.settings.load()
    await this.sessions.load()
    await this.browser.start(window)

    console.log(`[config] userData = ${userData.dir}`)
    console.log(`[config] settings = ${this.settings.path}`)
    console.log(`[config] sessions = ${this.sessions.directory}`)
    console.log(`[config] web cache = ${userData.webCacheDir}`)
    if (userData.migrated.length > 0) {
      console.log(`[config] 已从旧 profile 迁移：${userData.migrated.join(', ')}`)
    }
    console.log(`[llm] transport = ${resolveTransportKind()} (LLM_TRANSPORT 可切换)`)

    this.browser.subscribe((state) => this.sendToRenderer(IPC.browser.state, state))
    this.downloads.subscribe((items) => this.sendToRenderer(IPC.downloads.changed, items))

    registerIpcHandlers({
      settings: this.settings,
      sessions: this.sessions,
      browser: this.browser,
      downloads: this.downloads,
      runner: this.runner,
      cdpPort: this.cdpPort,
      getWindow: () => this.mainWindow.current
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) this.mainWindow.create()
    })
  }

  async shutdown(): Promise<void> {
    await this.browser.dispose().catch(() => undefined)
    await this.sessions.flush().catch(() => undefined)
  }

  private sendToRenderer(channel: string, payload: unknown): void {
    const contents = this.mainWindow.webContents
    if (contents && !contents.isDestroyed()) contents.send(channel, payload)
  }
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  const application = new Application()

  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0]
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    void application.shutdown()
  })

  void application.start()
}
