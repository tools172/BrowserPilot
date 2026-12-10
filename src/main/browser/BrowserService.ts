import type { BrowserWindow } from 'electron'
import { webContents } from 'electron'
import type { BrowserCommand, BrowserState, BrowserTabInfo, BrowserBackendKind, Rect } from '@shared/types'
import type { SettingsStore } from '../config/SettingsStore'
import { BrowserBackendFactory } from './BrowserBackendFactory'
import type { IBrowserBackend } from './IBrowserBackend'
import type { ActionResult, PageSnapshot, PageText } from './PageAutomation'

export type BrowserStateListener = (state: BrowserState) => void

/**
 * Facade the rest of the app uses.
 *
 * Owns the active backend, turns backend events into renderer state, and
 * exposes one high level operation per capability. Agent tools and the UI
 * chrome both go through this class, never through a concrete backend.
 */
export class BrowserService {
  private readonly factory = new BrowserBackendFactory()
  private readonly listeners = new Set<BrowserStateListener>()

  private backend: IBrowserBackend | null = null
  private hostWindow: BrowserWindow | null = null
  private unsubscribe: (() => void) | null = null
  private statusText = ''

  constructor(private readonly settings: SettingsStore) {}

  /* ---------------------------------------------------------------------- */
  /* Lifecycle                                                              */
  /* ---------------------------------------------------------------------- */

  async start(hostWindow: BrowserWindow): Promise<void> {
    this.hostWindow = hostWindow
    await this.mountBackend()
  }

  async dispose(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = null
    await this.backend?.dispose()
    this.backend = null
  }

  /** Re-creates the backend, e.g. after the user switches implementation. */
  async restart(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = null
    await this.backend?.dispose()
    await this.mountBackend()
  }

  private async mountBackend(): Promise<void> {
    if (!this.hostWindow) throw new Error('browser service started without a host window')

    const { browser } = this.settings.get()
    const { backend, requested } = this.factory.create(browser.backend)
    if (backend.kind !== requested) {
      console.warn(`[browser] backend "${requested}" is unavailable, falling back to "${backend.kind}"`)
    }

    this.backend = backend
    this.unsubscribe = backend.subscribe((event) => {
      if (event.type === 'status') this.statusText = event.text
      this.emitState()
    })

    await backend.init({ hostWindow: this.hostWindow, homeUrl: browser.homeUrl })
    await backend.createTab(browser.homeUrl)
    this.emitState()
  }

  /* ---------------------------------------------------------------------- */
  /* State                                                                  */
  /* ---------------------------------------------------------------------- */

  get backendKind(): BrowserBackendKind {
    return this.backend?.kind ?? this.settings.get().browser.backend
  }

  availableBackends(): Array<{ kind: BrowserBackendKind; label: string; supported: boolean }> {
    return this.factory.list().map(({ kind, label, supported }) => ({ kind, label, supported }))
  }

  getState(): BrowserState {
    if (!this.backend) {
      return { backend: this.settings.get().browser.backend, tabs: [], activeTabId: null, statusText: '' }
    }
    return {
      backend: this.backend.kind,
      tabs: this.backend.listTabs(),
      activeTabId: this.backend.getActiveTabId(),
      statusText: this.statusText
    }
  }

  subscribe(listener: BrowserStateListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emitState(): void {
    const state = this.getState()
    for (const listener of this.listeners) listener(state)
  }

  /* ---------------------------------------------------------------------- */
  /* Renderer bridge                                                        */
  /* ---------------------------------------------------------------------- */

  /** Registers a `<webview>` guest mounted by the renderer. */
  attachGuest(tabId: string, guestId: number): void {
    if (!this.backend || !this.hostWindow) return

    const guest = webContents.fromId(guestId)
    if (!guest || guest.isDestroyed()) return

    // Only guests owned by the *browser panel* of the host window are accepted;
    // the host window's own page can never become an agent target.
    if (guest.hostWebContents?.id !== this.hostWindow.webContents.id) return

    this.backend.attachWebContents(tabId, guest)
  }

  setBounds(rect: Rect): void {
    this.backend?.setBounds(rect)
  }

  /* ---------------------------------------------------------------------- */
  /* UI commands                                                            */
  /* ---------------------------------------------------------------------- */

  async handleCommand(command: BrowserCommand): Promise<void> {
    const backend = this.requireBackend()
    const activeId = backend.getActiveTabId()

    switch (command.type) {
      case 'new-tab':
        await this.openTab(command.url)
        return
      case 'close-tab':
        await backend.closeTab(command.tabId)
        return
      case 'activate-tab':
        await backend.activateTab(command.tabId)
        return
      case 'navigate':
        if (!activeId) {
          await this.openTab(command.url)
          return
        }
        await backend.navigate(activeId, command.url)
        return
      case 'back':
        if (activeId) await backend.goBack(activeId)
        return
      case 'forward':
        if (activeId) await backend.goForward(activeId)
        return
      case 'reload':
        if (activeId) await backend.reload(activeId)
        return
      case 'stop':
        if (activeId) await backend.stop(activeId)
        return
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Agent facing operations                                                */
  /* ---------------------------------------------------------------------- */

  listTabs(): { tabs: BrowserTabInfo[]; activeTabId: string | null } {
    const backend = this.requireBackend()
    return { tabs: backend.listTabs(), activeTabId: backend.getActiveTabId() }
  }

  async openTab(url?: string, activate = true): Promise<BrowserTabInfo> {
    const backend = this.requireBackend()
    const target = url?.trim() || this.settings.get().browser.homeUrl
    const tab = await backend.createTab(target, { activate })
    await backend.waitForReady(tab.id).catch(() => undefined)
    return backend.getTab(tab.id) ?? tab
  }

  async closeTab(tabId: string): Promise<void> {
    await this.requireBackend().closeTab(tabId)
  }

  async activateTab(tabId: string): Promise<void> {
    await this.requireBackend().activateTab(tabId)
  }

  async navigate(url: string, tabId?: string): Promise<BrowserTabInfo> {
    const backend = this.requireBackend()
    const target = this.resolveTabId(tabId)
    await backend.navigate(target, url)
    await this.waitForLoad(target).catch(() => undefined)
    return this.requireTab(target)
  }

  async goBack(tabId?: string): Promise<void> {
    await this.requireBackend().goBack(this.resolveTabId(tabId))
  }

  async goForward(tabId?: string): Promise<void> {
    await this.requireBackend().goForward(this.resolveTabId(tabId))
  }

  async reload(tabId?: string): Promise<void> {
    const backend = this.requireBackend()
    const target = this.resolveTabId(tabId)
    await backend.reload(target)
    await this.waitForLoad(target).catch(() => undefined)
  }

  async stop(tabId?: string): Promise<void> {
    await this.requireBackend().stop(this.resolveTabId(tabId))
  }

  async snapshot(tabId?: string): Promise<PageSnapshot> {
    return this.requireBackend().getAutomation(this.resolveTabId(tabId)).then((page) => page.snapshot())
  }

  async readPage(tabId?: string, maxChars?: number): Promise<PageText> {
    const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
    return page.read(maxChars)
  }

  async clickRef(ref: number, tabId?: string): Promise<ActionResult> {
    const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
    const result = await page.click(ref)
    await this.settle()
    return result
  }

  async typeInto(ref: number, text: string, submit = false, tabId?: string): Promise<ActionResult> {
    const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
    const result = await page.type(ref, text, submit)
    await this.settle()
    return result
  }

  /** Attaches a local file to a file input (see `PageAutomation.upload`). */
  async uploadFile(ref: number, filePath: string, tabId?: string): Promise<ActionResult> {
    const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
    const result = await page.upload(ref, filePath)
    await this.settle()
    return result
  }

  async scrollPage(
    mode: 'by' | 'top' | 'bottom' | 'element',
    amount = 0,
    ref: number | null = null,
    tabId?: string
  ): Promise<ActionResult> {
    const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
    return page.scroll(mode, amount, ref)
  }

  /** Waits (bounded) for the active tab to finish loading. */
  async waitForLoad(tabId?: string, timeoutMs = 10_000): Promise<BrowserTabInfo> {
    const target = this.resolveTabId(tabId)

    const deadline = Date.now() + timeoutMs
    let tab = this.requireTab(target)
    while (tab.loading && Date.now() < deadline) {
      await delay(120)
      tab = this.requireTab(target)
    }
    return tab
  }

  /** Gives SPA navigations a beat to react to a click / submit. */
  private async settle(): Promise<void> {
    await delay(400)
    const activeId = this.backend?.getActiveTabId()
    if (activeId && this.backend?.getTab(activeId)?.loading) {
      await this.waitForLoad(activeId, 8_000).catch(() => undefined)
    }
    await delay(150)
  }

  private resolveTabId(tabId?: string): string {
    const backend = this.requireBackend()
    if (tabId) {
      if (!backend.getTab(tabId)) throw new Error(`unknown tab: ${tabId}`)
      return tabId
    }
    const activeId = backend.getActiveTabId()
    if (!activeId) throw new Error('no browser tab is open; call browser_open_tab first')
    return activeId
  }

  private requireTab(tabId: string): BrowserTabInfo {
    const tab = this.requireBackend().getTab(tabId)
    if (!tab) throw new Error(`unknown tab: ${tabId}`)
    return tab
  }

  private requireBackend(): IBrowserBackend {
    if (!this.backend) throw new Error('browser is not ready yet')
    return this.backend
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
