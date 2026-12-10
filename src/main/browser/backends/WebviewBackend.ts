import { BaseBrowserBackend, type ManagedTab } from '../BaseBrowserBackend'

/**
 * `webview` implementation: the `<webview>` element lives in the renderer, so
 * this backend owns only the tab bookkeeping. The renderer tells us which guest
 * `webContents` it mounted (`browser.attach`), at which point the shared base
 * class takes over navigation, events and page automation.
 */
export class WebviewBackend extends BaseBrowserBackend {
  readonly kind = 'webview' as const

  /** Nothing to do: the renderer reacts to the tab list and mounts a webview. */
  protected async createView(_tab: ManagedTab): Promise<void> {
    /* handled by attachWebContents() once the guest is ready */
  }

  protected async destroyView(tab: ManagedTab): Promise<void> {
    const wc = tab.wc
    tab.wc = null
    tab.ready = false
    if (wc && !wc.isDestroyed()) wc.close()
  }
}
