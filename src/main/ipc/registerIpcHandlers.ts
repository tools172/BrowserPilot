import { app, ipcMain, session, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/channels'
import { BROWSER_PARTITION } from '@shared/defaults'
import type {
  AppInfo,
  AppSettings,
  BrowserCommand,
  BrowserDataScope,
  ChooseFileResult,
  DownloadInfo,
  LlmSettings,
  Rect,
  UpdateState
} from '@shared/types'
import type { AgentRunner } from '../agent/AgentRunner'
import type { BrowserService } from '../browser/BrowserService'
import type { SettingsStore } from '../config/SettingsStore'
import type { DownloadService } from '../downloads/DownloadService'
import { OpenAiCompatibleClient } from '../llm/OpenAiCompatibleClient'
import type { SessionStore } from '../sessions/SessionStore'
import type { UpdateService } from '../update/UpdateService'

export interface IpcDependencies {
  settings: SettingsStore
  sessions: SessionStore
  browser: BrowserService
  downloads: DownloadService
  runner: AgentRunner
  updates: UpdateService
  cdpPort: number | null
  getWindow: () => BrowserWindow | null
}

/**
 * Wires every renderer-facing operation. Handlers are only honoured when the
 * call comes from our own window, so a compromised webview cannot drive the app.
 */
export function registerIpcHandlers(deps: IpcDependencies): void {
  const { settings, sessions, browser, downloads, runner, updates, cdpPort, getWindow } = deps

  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return !!window && !window.isDestroyed() && event.sender.id === window.webContents.id
  }

  const handle = <T>(channel: string, handler: (...args: never[]) => Promise<T>): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!trusted(event)) throw new Error('untrusted sender')
      return handler(...(args as never[]))
    })
  }

  /* ---------------------------------------------------------------- app -- */
  handle<AppInfo>(IPC.app.info, async () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    configPath: settings.path,
    sessionsPath: sessions.directory,
    cachePath: app.getPath('sessionData'),
    cdpPort
  }))

  handle<void>(IPC.app.openExternal, async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('only http(s) urls can be opened externally')
    await shell.openExternal(url)
  })

  /* ----------------------------------------------------------- settings -- */
  handle<AppSettings>(IPC.settings.get, async () => settings.get())

  handle<AppSettings>(IPC.settings.save, async (next: AppSettings) => {
    const previous = settings.get()
    const saved = await settings.save(next)
    if (previous.browser.backend !== saved.browser.backend) {
      await browser.restart()
    }
    return saved
  })

  handle(IPC.settings.probeLlm, async (llm: LlmSettings) => {
    return new OpenAiCompatibleClient(llm).probe()
  })

  /* ----------------------------------------------------------- sessions -- */
  handle(IPC.sessions.list, async () => sessions.list())
  handle(IPC.sessions.get, async (id: string) => sessions.get(id) ?? null)
  handle(IPC.sessions.create, async () => sessions.create())
  handle(IPC.sessions.rename, async (id: string, title: string) => {
    sessions.rename(id, title)
  })
  handle(IPC.sessions.remove, async (id: string) => {
    sessions.remove(id)
  })

  /* --------------------------------------------------------------- chat -- */
  handle(IPC.chat.send, async (sessionId: string, text: string) => {
    runner.send(sessionId, text)
  })
  handle(IPC.chat.abort, async (sessionId: string) => {
    runner.abort(sessionId)
  })

  /* ------------------------------------------------------------ browser -- */
  handle(IPC.browser.getState, async () => browser.getState())
  handle(IPC.browser.command, async (command: BrowserCommand) => {
    await browser.handleCommand(command)
  })
  handle(IPC.browser.availableBackends, async () => browser.availableBackends())

  handle<void>(IPC.browser.clearData, async (scope: BrowserDataScope) => {
    // 只动内嵌浏览器的分区：应用壳用的是默认分区，清数据不会影响 UI 自身。
    const browserSession = session.fromPartition(BROWSER_PARTITION)

    switch (scope) {
      case 'cache':
        await browserSession.clearCache()
        return
      case 'cookies':
        await browserSession.clearStorageData({ storages: ['cookies'] })
        return
      case 'all':
        await browserSession.clearCache()
        await browserSession.clearStorageData()
        await browserSession.clearAuthCache()
        return
      default:
        throw new Error(`unsupported data scope: ${String(scope)}`)
    }
  })

  handle<ChooseFileResult>(IPC.browser.chooseFile, async (tabId?: string) => browser.chooseFile(tabId))
  handle<void>(IPC.browser.cancelFileChooser, async (tabId?: string) =>
    browser.cancelFileChooser(tabId)
  )

  /* ----------------------------------------------------------- downloads -- */
  handle<DownloadInfo[]>(IPC.downloads.list, async () => downloads.list())
  handle<void>(IPC.downloads.cancel, async (id: string) => downloads.cancel(id))
  handle<void>(IPC.downloads.resume, async (id: string) => downloads.resume(id))
  handle<void>(IPC.downloads.open, async (id: string) => downloads.open(id))
  handle<void>(IPC.downloads.showInFolder, async (id: string) => downloads.showInFolder(id))
  handle<void>(IPC.downloads.saveAs, async (id: string) => downloads.saveAs(id))
  handle<void>(IPC.downloads.openFolder, async () => downloads.openFolder())
  handle<void>(IPC.downloads.dismiss, async (id: string) => downloads.dismiss(id))

  /* -------------------------------------------------------------- update -- */
  handle<UpdateState>(IPC.update.getState, async () => updates.getState())
  handle<UpdateState>(IPC.update.check, async () => updates.check({ manual: true }))
  handle<UpdateState>(IPC.update.download, async () => {
    await updates.download()
    return updates.getState()
  })
  handle<void>(IPC.update.cancelDownload, async () => updates.cancelDownload())
  handle<void>(IPC.update.later, async () => updates.later())
  handle<void>(IPC.update.ignore, async () => updates.ignore())
  handle<void>(IPC.update.resetIgnore, async () => updates.resetIgnore())
  handle<void>(IPC.update.openRelease, async () => updates.openRelease())
  handle<void>(IPC.update.install, async () => updates.install())

  ipcMain.on(IPC.browser.attach, (event, tabId: string, guestId: number) => {
    const window = getWindow()
    if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id) return
    browser.attachGuest(tabId, guestId)
  })

  ipcMain.on(IPC.browser.bounds, (event, rect: Rect) => {
    const window = getWindow()
    if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id) return
    browser.setBounds(rect)
  })
}
