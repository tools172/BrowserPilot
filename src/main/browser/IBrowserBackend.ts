import type { BrowserWindow, WebContents } from 'electron'
import type { BrowserBackendKind, BrowserTabInfo, Rect } from '@shared/types'
import type { FileChooserBroker } from './FileChooserBroker'
import type { PageAutomation } from './PageAutomation'

/** Everything a backend needs from the host application. */
export interface BrowserBackendContext {
  /** The window that hosts the browser *panel*; never a browsing target itself. */
  hostWindow: BrowserWindow
  homeUrl: string
  /** App-wide interceptor for the page's file chooser dialogs. */
  fileChoosers: FileChooserBroker
}

export type BrowserBackendEvent =
  | { type: 'changed' }
  | { type: 'status'; text: string }

export type BrowserBackendListener = (event: BrowserBackendEvent) => void

export interface CreateTabOptions {
  activate?: boolean
}

/**
 * Contract every embedded-browser implementation must fulfil.
 *
 * The UI (tabs / address bar / agent tools) only ever talks to this interface,
 * so a `WebContentsView` implementation can replace the `webview` one at
 * runtime without touching a single caller.
 */
export interface IBrowserBackend {
  readonly kind: BrowserBackendKind

  /** Called once, before any tab is created. */
  init(context: BrowserBackendContext): Promise<void>
  /** Releases every tab and native resource. */
  dispose(): Promise<void>

  subscribe(listener: BrowserBackendListener): () => void

  listTabs(): BrowserTabInfo[]
  getActiveTabId(): string | null
  getTab(tabId: string): BrowserTabInfo | undefined
  /** `webContents.id` of a tab, or null when the view is not mounted yet. */
  getWebContentsId(tabId: string): number | null

  createTab(url: string, options?: CreateTabOptions): Promise<BrowserTabInfo>
  closeTab(tabId: string): Promise<void>
  activateTab(tabId: string): Promise<void>

  navigate(tabId: string, url: string): Promise<void>
  goBack(tabId: string): Promise<void>
  goForward(tabId: string): Promise<void>
  reload(tabId: string): Promise<void>
  stop(tabId: string): Promise<void>

  waitForReady(tabId: string, timeoutMs?: number): Promise<void>

  /**
   * Binds a live guest web contents to a tab. Backends that cannot create their
   * own view (`webview`) receive it from the renderer; native backends call it
   * themselves right after creating the view.
   */
  attachWebContents(tabId: string, contents: WebContents): void

  /** Panel viewport in CSS px. Native backends position their view with it. */
  setBounds(rect: Rect): void

  /** Page automation bound to `tabId` (defaults to the active tab). */
  getAutomation(tabId?: string): Promise<PageAutomation>
}
