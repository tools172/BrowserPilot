import type { BrowserWindow } from 'electron'
import { webContents } from 'electron'
import type {
  BrowserCommand,
  BrowserState,
  BrowserTabInfo,
  BrowserBackendKind,
  ChooseFileResult,
  FileChooserInfo,
  Rect
} from '@shared/types'
import type { SettingsStore } from '../config/SettingsStore'
import { BrowserBackendFactory } from './BrowserBackendFactory'
import type { FileChooserResult } from './FileChooserBroker'
import { FileChooserBroker } from './FileChooserBroker'
import type { IBrowserBackend } from './IBrowserBackend'
import type {
  ActionResult,
  ClickOptions,
  KeyModifier,
  PageAutomation,
  PageInfo,
  PageSnapshot,
  PageText,
  TargetInfo,
  TargetSpec,
  TypeOptions
} from './PageAutomation'

export type BrowserStateListener = (state: BrowserState) => void
export type UserFileChosenListener = (event: { tabId: string; files: string[] }) => void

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
  private fileChoosers: FileChooserBroker | null = null
  private unsubscribe: (() => void) | null = null
  private statusText = ''
  private readonly userFileListeners = new Set<UserFileChosenListener>()

  constructor(private readonly settings: SettingsStore) {}

  /* ---------------------------------------------------------------------- */
  /* Lifecycle                                                              */
  /* ---------------------------------------------------------------------- */

  async start(hostWindow: BrowserWindow): Promise<void> {
    this.hostWindow = hostWindow
    this.fileChoosers?.dispose()
    this.fileChoosers = new FileChooserBroker(hostWindow)
    this.fileChoosers.subscribe((event) => {
      this.emitState()
      if (event.type === 'accepted' && event.source === 'user') {
        for (const listener of this.userFileListeners) {
          listener({ tabId: event.tabId, files: event.files })
        }
      }
    })
    await this.mountBackend()
  }

  async dispose(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = null
    await this.backend?.dispose()
    this.backend = null
    this.fileChoosers?.dispose()
    this.fileChoosers = null
    this.userFileListeners.clear()
  }

  /** Re-creates the backend, e.g. after the user switches implementation. */
  async restart(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = null
    await this.backend?.dispose()
    this.fileChoosers?.reset()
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

    await backend.init({
      hostWindow: this.hostWindow,
      homeUrl: browser.homeUrl,
      fileChoosers: this.requireFileChoosers()
    })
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
      return {
        backend: this.settings.get().browser.backend,
        tabs: [],
        activeTabId: null,
        statusText: '',
        fileChooser: null
      }
    }
    const activeTabId = this.backend.getActiveTabId()
    return {
      backend: this.backend.kind,
      tabs: this.backend.listTabs(),
      activeTabId,
      statusText: this.statusText,
      fileChooser: activeTabId ? (this.fileChoosers?.getPending(activeTabId) ?? null) : null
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
    return this.automation(tabId).then((page) => page.snapshot())
  }

  async readPage(tabId?: string, maxChars?: number): Promise<PageText> {
    const page = await this.automation(tabId)
    return page.read(maxChars)
  }

  async pageInfo(tabId?: string): Promise<PageInfo> {
    const page = await this.automation(tabId)
    return page.info()
  }

  /** Page zoom of the tab (1 = 100%). */
  async zoom(tabId?: string): Promise<number> {
    const page = await this.automation(tabId)
    return page.zoom()
  }

  /** Sets the page zoom; zooming out widens the CSS viewport for narrow panels. */
  async setZoom(factor: number, tabId?: string): Promise<number> {
    const page = await this.automation(tabId)
    return page.setZoom(factor)
  }

  /** Resolves a target (ref / selector / text) and reports where it is. */
  async locate(spec: TargetSpec, tabId?: string): Promise<TargetInfo> {
    const page = await this.automation(tabId)
    return page.target(spec)
  }

  async click(spec: TargetSpec, options: ClickOptions = {}, tabId?: string): Promise<ActionResult> {
    const target = this.resolveTabId(tabId)
    // Arm chooser interception before the click: the reaction is synchronous.
    await this.fileChoosers?.prepare(target)
    const page = await this.requireBackend().getAutomation(target)
    const result = await page.click(spec, options)
    if (result.ok) await this.settle(target)
    return result
  }

  async hover(spec: TargetSpec, tabId?: string): Promise<ActionResult> {
    const page = await this.automation(tabId)
    return page.hover(spec)
  }

  async typeInto(
    spec: TargetSpec,
    text: string,
    options: TypeOptions = {},
    tabId?: string
  ): Promise<ActionResult> {
    const target = this.resolveTabId(tabId)
    const page = await this.requireBackend().getAutomation(target)
    const result = await page.type(spec, text, options)
    if (result.ok && options.submit) await this.settle(target)
    return result
  }

  async pressKey(key: string, modifiers: KeyModifier[] = [], tabId?: string): Promise<ActionResult> {
    const target = this.resolveTabId(tabId)
    const page = await this.requireBackend().getAutomation(target)
    page.pressKey(key, modifiers)
    await this.settle(target)
    return { ok: true, detail: `pressed ${modifiers.length ? `${modifiers.join('+')}+` : ''}${key}` }
  }

  async selectOption(ref: number, value: string, tabId?: string): Promise<ActionResult> {
    const target = this.resolveTabId(tabId)
    const page = await this.requireBackend().getAutomation(target)
    const result = await page.select(ref, value)
    if (result.ok) await this.settle(target)
    return result
  }

  async field(spec: TargetSpec, tabId?: string): Promise<ActionResult> {
    const page = await this.automation(tabId)
    return page.field(spec)
  }

  async evaluate(expression: string, tabId?: string): Promise<{ ok: boolean; value?: string; error?: string }> {
    const target = this.resolveTabId(tabId)
    // `browser_eval` is also used to click page buttons, so arm interception too.
    await this.fileChoosers?.prepare(target)
    const page = await this.requireBackend().getAutomation(target)
    return page.evaluate(expression)
  }

  async waitFor(
    condition: { selector?: string; text?: string; gone?: boolean; timeoutMs?: number },
    tabId?: string
  ): Promise<ActionResult> {
    const page = await this.automation(tabId)
    return page.waitFor(
      condition.selector ?? null,
      condition.text ?? null,
      condition.gone === true,
      condition.timeoutMs ?? 8_000
    )
  }

  /** Attaches local files to a file input (see `PageAutomation.upload`). */
  async uploadFiles(ref: number, files: string[], tabId?: string): Promise<ActionResult> {
    const target = this.resolveTabId(tabId)
    const page = await this.requireBackend().getAutomation(target)
    const result = await page.upload(ref, files)
    if (result.ok) await this.settle(target)
    return result
  }

  /* ---------------------------------------------------------------------- */
  /* File chooser                                                           */
  /* ---------------------------------------------------------------------- */

  /** The chooser a page is currently waiting on (null when there is none). */
  getFileChooser(tabId?: string): FileChooserInfo | null {
    const target = this.resolveTabId(tabId)
    return this.fileChoosers?.getPending(target) ?? null
  }

  /** Result of the tab's most recent chooser (useful for a late `status` query). */
  getLastFileChooser(tabId?: string): { status: 'accepted' | 'cancelled'; files: string[]; at: number } | null {
    const target = this.resolveTabId(tabId)
    return this.fileChoosers?.getLast(target) ?? null
  }

  /** Attaches files the agent already knows to the waiting chooser. */
  async uploadToChooser(files: string[], tabId?: string): Promise<FileChooserResult> {
    const target = this.resolveTabId(tabId)
    const result = await this.requireFileChoosers().accept(target, files, 'agent')
    if (result.ok) await this.settle(target)
    return result
  }

  /** Lets the user pick a file in an app-owned dialog and attaches it. */
  async chooseFile(tabId?: string): Promise<ChooseFileResult> {
    const target = this.resolveTabId(tabId)
    const result = await this.requireFileChoosers().openForUser(target)
    if (result.ok) await this.settle(target)
    return {
      ok: result.ok,
      cancelled: result.cancelled === true,
      files: result.files ?? [],
      ...(result.error ? { error: result.error } : {})
    }
  }

  /** Dismisses the waiting chooser. */
  async cancelFileChooser(tabId?: string): Promise<void> {
    const target = this.resolveTabId(tabId)
    await this.requireFileChoosers().cancel(target, 'user')
  }

  /**
   * Fires when the *user* (not the agent) selected files in the app-owned
   * dialog, so the agent can resume the task without an extra message.
   */
  onUserFileChosen(listener: UserFileChosenListener): () => void {
    this.userFileListeners.add(listener)
    return () => this.userFileListeners.delete(listener)
  }

  async scrollPage(
    mode: 'by' | 'top' | 'bottom' | 'element',
    amount = 0,
    ref: number | null = null,
    tabId?: string
  ): Promise<ActionResult> {
    const page = await this.automation(tabId)
    return page.scroll(mode, amount, ref)
  }

  private async automation(tabId?: string): Promise<PageAutomation> {
    const backend = this.requireBackend()
    return backend.getAutomation(this.resolveTabId(tabId))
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

  /**
   * Gives SPA navigations a beat to react to a click / submit.
   *
   * `tabId` is the tab the action actually ran on, not the foreground tab: the
   * agent may operate a background tab, and waiting on the wrong tab would both
   * miss the navigation and delay the next step.
   */
  private async settle(tabId?: string): Promise<void> {
    await delay(400)
    const id = tabId ?? this.backend?.getActiveTabId()
    if (!id) return
    if (this.backend?.getTab(id)?.loading) {
      await this.waitForLoad(id, 8_000).catch(() => undefined)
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

  private requireFileChoosers(): FileChooserBroker {
    if (!this.fileChoosers) throw new Error('browser is not ready yet')
    return this.fileChoosers
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
