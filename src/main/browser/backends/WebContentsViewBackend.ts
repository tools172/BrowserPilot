import { WebContentsView } from 'electron'
import { BROWSER_PARTITION } from '@shared/defaults'
import type { Rect } from '@shared/types'
import type { BrowserBackendContext } from '../IBrowserBackend'
import { BaseBrowserBackend, type ManagedTab } from '../BaseBrowserBackend'

const HIDDEN_BOUNDS: Rect = { x: 0, y: 0, width: 0, height: 0 }

/**
 * Alternative backend built on `WebContentsView`.
 *
 * Kept fully symmetric with `WebviewBackend` on purpose: it lets the project
 * compare both implementations at runtime (see the backend selector in
 * Settings) and validates that no caller depends on `<webview>` specifics.
 *
 * The native view is layered above the renderer by Electron, so it is
 * positioned with the rect reported by the browser panel (`browser.bounds`).
 */
export class WebContentsViewBackend extends BaseBrowserBackend {
  readonly kind = 'webcontentsview' as const

  private readonly views = new Map<string, WebContentsView>()

  static isSupported(): boolean {
    return typeof WebContentsView === 'function'
  }

  override async init(context: BrowserBackendContext): Promise<void> {
    await super.init(context)
    this.context.hostWindow.on('resize', () => this.layout())
    context.hostWindow.on('closed', () => this.views.clear())
  }

  override setBounds(rect: Rect): void {
    super.setBounds(rect)
    this.layout()
  }

  protected async createView(tab: ManagedTab): Promise<void> {
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: BROWSER_PARTITION
      }
    })

    this.views.set(tab.id, view)
    this.context.hostWindow.contentView.addChildView(view)
    this.applyBounds(view, tab.id === this.activeId)

    this.attachWebContents(tab.id, view.webContents)
    void view.webContents.loadURL(tab.url).catch(() => undefined)
  }

  protected async destroyView(tab: ManagedTab): Promise<void> {
    const view = this.views.get(tab.id)
    if (!view) return

    this.views.delete(tab.id)
    this.context.hostWindow.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  protected override onActiveChanged(tab: ManagedTab): void {
    for (const [id, view] of this.views) this.applyBounds(view, id === tab.id)
  }

  private layout(): void {
    for (const [id, view] of this.views) this.applyBounds(view, id === this.activeId)
  }

  private applyBounds(view: WebContentsView, visible: boolean): void {
    const { x, y, width, height } = this.bounds
    if (!visible || width <= 0 || height <= 0) {
      view.setBounds(HIDDEN_BOUNDS)
      return
    }
    view.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    })
  }
}
