import type { WebContents } from 'electron'
import type { BrowserBackendKind, BrowserTabInfo, Rect } from '@shared/types'
import { newId } from '../util/ids'
import { isAllowedUrl, normalizeNavigationTarget } from '../util/urls'
import type {
  BrowserBackendContext,
  BrowserBackendEvent,
  BrowserBackendListener,
  CreateTabOptions,
  IBrowserBackend
} from './IBrowserBackend'
import { PageAutomation } from './PageAutomation'
import { showTabContextMenu } from './tabContextMenu'

/** Internal, mutable tab record owned by the backend. */
export interface ManagedTab extends BrowserTabInfo {
  wc: WebContents | null
}

/**
 * Template-method base class: tab bookkeeping, navigation, event wiring and
 * page automation are implemented once here; subclasses only provide the way a
 * view is created/destroyed (`createView` / `destroyView`) and activated.
 */
export abstract class BaseBrowserBackend implements IBrowserBackend {
  abstract readonly kind: BrowserBackendKind

  protected context!: BrowserBackendContext
  protected readonly tabs = new Map<string, ManagedTab>()
  protected activeId: string | null = null
  protected bounds: Rect = { x: 0, y: 0, width: 0, height: 0 }

  private readonly listeners = new Set<BrowserBackendListener>()

  async init(context: BrowserBackendContext): Promise<void> {
    this.context = context
    await this.setup()
  }

  async dispose(): Promise<void> {
    for (const id of [...this.tabs.keys()]) {
      await this.closeTab(id).catch(() => undefined)
    }
    this.listeners.clear()
  }

  subscribe(listener: BrowserBackendListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /* ---------------------------------------------------------------------- */
  /* Tab lifecycle                                                          */
  /* ---------------------------------------------------------------------- */

  async createTab(url: string, options: CreateTabOptions = {}): Promise<BrowserTabInfo> {
    const id = newId('tab')
    const tab: ManagedTab = {
      id,
      url: normalizeNavigationTarget(url, this.context.homeUrl),
      title: 'New Tab',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      ready: false,
      error: null,
      wc: null
    }

    this.tabs.set(id, tab)
    if (options.activate !== false || this.activeId === null) this.activeId = id

    this.emit({ type: 'changed' })
    await this.createView(tab)
    return toInfo(tab)
  }

  async closeTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (!tab) return

    this.context?.fileChoosers.detach(tabId)
    this.tabs.delete(tabId)
    await this.destroyView(tab)

    if (this.activeId === tabId) {
      this.activeId = this.tabs.keys().next().value ?? null
    }
    this.emit({ type: 'changed' })
  }

  async activateTab(tabId: string): Promise<void> {
    const tab = this.requireTab(tabId)
    this.activeId = tab.id
    this.onActiveChanged(tab)
    this.emit({ type: 'changed' })
  }

  listTabs(): BrowserTabInfo[] {
    return [...this.tabs.values()].map(toInfo)
  }

  getActiveTabId(): string | null {
    return this.activeId
  }

  getTab(tabId: string): BrowserTabInfo | undefined {
    const tab = this.tabs.get(tabId)
    return tab ? toInfo(tab) : undefined
  }

  getWebContentsId(tabId: string): number | null {
    const wc = this.tabs.get(tabId)?.wc
    return wc && !wc.isDestroyed() ? wc.id : null
  }

  /* ---------------------------------------------------------------------- */
  /* Navigation                                                             */
  /* ---------------------------------------------------------------------- */

  async navigate(tabId: string, url: string): Promise<void> {
    const tab = this.requireTab(tabId)
    const target = normalizeNavigationTarget(url, this.context.homeUrl)
    const wc = await this.requireWebContents(tab.id)

    try {
      await wc.loadURL(target)
    } catch (error) {
      const message = errorMessage(error)
      // ERR_ABORTED (-3) happens whenever a navigation is superseded.
      if (!/ERR_ABORTED/.test(message)) {
        tab.error = message
        this.emit({ type: 'changed' })
        throw new Error(`navigation to ${target} failed: ${message}`)
      }
    }
  }

  async goBack(tabId: string): Promise<void> {
    const wc = await this.requireWebContents(tabId)
    if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  }

  async goForward(tabId: string): Promise<void> {
    const wc = await this.requireWebContents(tabId)
    if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  }

  async reload(tabId: string): Promise<void> {
    const wc = await this.requireWebContents(tabId)
    wc.reload()
  }

  async stop(tabId: string): Promise<void> {
    const wc = await this.requireWebContents(tabId)
    wc.stop()
  }

  async waitForReady(tabId: string, timeoutMs = 15_000): Promise<void> {
    const tab = this.requireTab(tabId)
    if (tab.ready) return

    await new Promise<void>((resolve, reject) => {
      let off: () => void = () => undefined
      const timer = setTimeout(() => {
        off()
        reject(new Error('the browser panel did not mount in time'))
      }, timeoutMs)

      off = this.subscribe((event) => {
        if (event.type !== 'changed' || !tab.ready) return
        clearTimeout(timer)
        off()
        resolve()
      })
    })
  }

  setBounds(rect: Rect): void {
    this.bounds = rect
  }

  async getAutomation(tabId?: string): Promise<PageAutomation> {
    const tab = tabId ? this.requireTab(tabId) : this.requireActiveTab()
    const wc = await this.requireWebContents(tab.id)
    return new PageAutomation(wc)
  }

  /* ---------------------------------------------------------------------- */
  /* Web contents binding (shared by all backends)                          */
  /* ---------------------------------------------------------------------- */

  /**
   * Wires an already-mounted web contents to a tab. Called by the `webview`
   * backend when the renderer reports its guest, and by the native backend
   * right after it creates its own view.
   */
  attachWebContents(tabId: string, wc: WebContents): void {
    const tab = this.requireTab(tabId)
    if (tab.wc && tab.wc.id === wc.id) return
    tab.wc = wc
    tab.ready = true
    tab.error = null
    this.context.fileChoosers.attach(tab.id, wc)
    this.wireEvents(tab, wc)
    this.syncFromWebContents(tab)
    this.emit({ type: 'changed' })
  }

  /* ---------------------------------------------------------------------- */
  /* Backend specific hooks                                                 */
  /* ---------------------------------------------------------------------- */

  protected async setup(): Promise<void> {
    /* optional */
  }

  /** Create (or wait for) the visual layer of `tab`. */
  protected abstract createView(tab: ManagedTab): Promise<void>

  /** Tear the visual layer down; must not throw if it is already gone. */
  protected abstract destroyView(tab: ManagedTab): Promise<void>

  protected onActiveChanged(_tab: ManagedTab): void {
    /* optional */
  }

  /* ---------------------------------------------------------------------- */
  /* Helpers                                                                */
  /* ---------------------------------------------------------------------- */

  protected emit(event: BrowserBackendEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  protected emitChanged(): void {
    this.emit({ type: 'changed' })
  }

  protected requireTab(tabId: string): ManagedTab {
    const tab = this.tabs.get(tabId)
    if (!tab) throw new Error(`unknown tab: ${tabId}`)
    return tab
  }

  protected requireActiveTab(): ManagedTab {
    if (!this.activeId) throw new Error('no browser tab is open')
    return this.requireTab(this.activeId)
  }

  protected async requireWebContents(tabId: string): Promise<WebContents> {
    const tab = this.requireTab(tabId)
    if (!tab.wc || tab.wc.isDestroyed()) {
      await this.waitForReady(tabId)
    }
    const wc = tab.wc
    if (!wc || wc.isDestroyed()) throw new Error('browser tab is not available')
    return wc
  }

  private wireEvents(tab: ManagedTab, wc: WebContents): void {
    const guard = (): boolean => !wc.isDestroyed() && this.tabs.get(tab.id) === tab

    wc.on('did-start-loading', () => {
      if (!guard()) return
      tab.loading = true
      tab.error = null
      this.context?.fileChoosers.clearForNavigation(tab.id)
      this.emitChanged()
    })

    wc.on('did-stop-loading', () => {
      if (!guard()) return
      this.syncFromWebContents(tab)
      this.emitChanged()
    })

    wc.on('did-finish-load', () => {
      if (!guard()) return
      this.syncFromWebContents(tab)
      this.emitChanged()
    })

    wc.on('did-navigate', () => {
      if (!guard()) return
      this.syncFromWebContents(tab)
      this.emitChanged()
    })

    wc.on('did-navigate-in-page', () => {
      if (!guard()) return
      this.syncFromWebContents(tab)
      this.emitChanged()
    })

    wc.on('page-title-updated', (_event, title) => {
      if (!guard()) return
      tab.title = title || tab.title
      this.emitChanged()
    })

    wc.on('page-favicon-updated', (_event, favicons) => {
      if (!guard()) return
      tab.faviconUrl = favicons[0] ?? null
      this.emitChanged()
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (!guard() || !isMainFrame || errorCode === -3) return
      tab.loading = false
      tab.error = `${errorDescription} (${errorCode})`
      this.emitChanged()
    })

    wc.on('render-process-gone', (_event, details) => {
      if (!guard()) return
      tab.loading = false
      tab.ready = false
      tab.error = `page crashed: ${details.reason}`
      this.emitChanged()
    })

    wc.on('update-target-url', (_event, url) => {
      if (!guard()) return
      this.emit({ type: 'status', text: url })
    })

    // 页面右键菜单：导航、复制粘贴、链接、检查元素 / 开发者工具。
    wc.on('context-menu', (_event, params) => {
      if (!guard()) return
      showTabContextMenu({
        window: this.context.hostWindow,
        wc,
        params,
        openInNewTab: (url) => {
          void this.createTab(url).then((created) => this.activateTab(created.id))
        }
      })
    })

    wc.on('destroyed', () => {
      if (this.tabs.get(tab.id) !== tab) return
      this.context?.fileChoosers.detach(tab.id)
      tab.wc = null
      tab.ready = false
      this.emitChanged()
    })

    wc.on('will-navigate', (event, url) => {
      if (!isAllowedUrl(url)) event.preventDefault()
    })

    // `target=_blank` / window.open stay inside the embedded browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedUrl(url)) {
        void this.createTab(url).then((created) => this.activateTab(created.id))
      }
      return { action: 'deny' }
    })
  }

  private syncFromWebContents(tab: ManagedTab): void {
    const wc = tab.wc
    if (!wc || wc.isDestroyed()) return

    tab.url = wc.getURL() || tab.url
    tab.title = wc.getTitle() || tab.title
    tab.loading = wc.isLoading()
    tab.canGoBack = wc.navigationHistory.canGoBack()
    tab.canGoForward = wc.navigationHistory.canGoForward()
  }
}

export function toInfo(tab: ManagedTab): BrowserTabInfo {
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title,
    faviconUrl: tab.faviconUrl,
    loading: tab.loading,
    canGoBack: tab.canGoBack,
    canGoForward: tab.canGoForward,
    ready: tab.ready,
    error: tab.error
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
