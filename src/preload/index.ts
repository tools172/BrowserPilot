import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '../shared/channels'
import type {
  AppSettings,
  BrowserCommand,
  BrowserDataScope,
  BrowserState,
  ChatStreamEvent,
  DownloadInfo,
  LlmSettings,
  Rect,
  RendererApi,
  UpdateState
} from '../shared/types'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

/**
 * The single, explicitly enumerated surface the renderer may use.
 * `contextIsolation` stays on and no Node API is exposed.
 */
const api: RendererApi = {
  app: {
    info: () => ipcRenderer.invoke(IPC.app.info),
    openExternal: (url: string) => ipcRenderer.invoke(IPC.app.openExternal, url)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settings.get),
    save: (next: AppSettings) => ipcRenderer.invoke(IPC.settings.save, next),
    probeLlm: (llm: LlmSettings) => ipcRenderer.invoke(IPC.settings.probeLlm, llm)
  },
  sessions: {
    list: () => ipcRenderer.invoke(IPC.sessions.list),
    get: (id: string) => ipcRenderer.invoke(IPC.sessions.get, id),
    create: () => ipcRenderer.invoke(IPC.sessions.create),
    remove: (id: string) => ipcRenderer.invoke(IPC.sessions.remove, id),
    rename: (id: string, title: string) => ipcRenderer.invoke(IPC.sessions.rename, id, title)
  },
  chat: {
    send: (sessionId: string, text: string) => ipcRenderer.invoke(IPC.chat.send, sessionId, text),
    abort: (sessionId: string) => ipcRenderer.invoke(IPC.chat.abort, sessionId),
    onEvent: (listener: (event: ChatStreamEvent) => void) => subscribe(IPC.chat.event, listener)
  },
  browser: {
    getState: () => ipcRenderer.invoke(IPC.browser.getState),
    availableBackends: () => ipcRenderer.invoke(IPC.browser.availableBackends),
    command: (command: BrowserCommand) => ipcRenderer.invoke(IPC.browser.command, command),
    clearData: (scope: BrowserDataScope) => ipcRenderer.invoke(IPC.browser.clearData, scope),
    attach: (tabId: string, guestId: number) => ipcRenderer.send(IPC.browser.attach, tabId, guestId),
    reportBounds: (rect: Rect) => ipcRenderer.send(IPC.browser.bounds, rect),
    chooseFile: (tabId?: string) => ipcRenderer.invoke(IPC.browser.chooseFile, tabId),
    cancelFileChooser: (tabId?: string) => ipcRenderer.invoke(IPC.browser.cancelFileChooser, tabId),
    onState: (listener: (state: BrowserState) => void) => subscribe(IPC.browser.state, listener)
  },
  downloads: {
    list: () => ipcRenderer.invoke(IPC.downloads.list),
    cancel: (id: string) => ipcRenderer.invoke(IPC.downloads.cancel, id),
    resume: (id: string) => ipcRenderer.invoke(IPC.downloads.resume, id),
    open: (id: string) => ipcRenderer.invoke(IPC.downloads.open, id),
    showInFolder: (id: string) => ipcRenderer.invoke(IPC.downloads.showInFolder, id),
    saveAs: (id: string) => ipcRenderer.invoke(IPC.downloads.saveAs, id),
    openFolder: () => ipcRenderer.invoke(IPC.downloads.openFolder),
    dismiss: (id: string) => ipcRenderer.invoke(IPC.downloads.dismiss, id),
    onChanged: (listener: (items: DownloadInfo[]) => void) =>
      subscribe(IPC.downloads.changed, listener)
  },
  update: {
    getState: () => ipcRenderer.invoke(IPC.update.getState),
    check: () => ipcRenderer.invoke(IPC.update.check),
    download: () => ipcRenderer.invoke(IPC.update.download),
    cancelDownload: () => ipcRenderer.invoke(IPC.update.cancelDownload),
    later: () => ipcRenderer.invoke(IPC.update.later),
    ignore: () => ipcRenderer.invoke(IPC.update.ignore),
    resetIgnore: () => ipcRenderer.invoke(IPC.update.resetIgnore),
    openRelease: () => ipcRenderer.invoke(IPC.update.openRelease),
    install: () => ipcRenderer.invoke(IPC.update.install),
    onState: (listener: (state: UpdateState) => void) => subscribe(IPC.update.changed, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
