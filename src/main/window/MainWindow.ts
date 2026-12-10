import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, shell } from 'electron'

/** Creates and owns the single application window. */
export class MainWindow {
  private window: BrowserWindow | null = null

  get current(): BrowserWindow | null {
    return this.window
  }

  get webContents(): Electron.WebContents | null {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null
  }

  create(): BrowserWindow {
    const window = new BrowserWindow({
      width: 1500,
      height: 940,
      minWidth: 1100,
      minHeight: 720,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1116' : '#f5f6f8',
      autoHideMenuBar: true,
      title: 'BrowserPilot',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        // Required by the `webview` backend; the native backend ignores it.
        webviewTag: true,
        spellcheck: false,
        // 发布版不允许给应用壳开 DevTools（连带关掉 Ctrl+Shift+I / 默认菜单项）；
        // 内嵌浏览器的标签页是独立 webContents，不受这里影响，始终可以开。
        devTools: !app.isPackaged
      }
    })

    this.window = window

    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      this.window = null
    })

    // The application shell must never navigate away from its own bundle.
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    void this.load(window).catch((error) => {
      console.error('[window] renderer failed to load:', error)
    })
    return window
  }

  private async load(window: BrowserWindow): Promise<void> {
    const devServerUrl = process.env['ELECTRON_RENDERER_URL']
    if (devServerUrl) {
      // dev server 有时比 Electron 晚几百毫秒就绪，重试几次避免开局白屏。
      await this.loadWithRetry(window, devServerUrl)
      return
    }
    await window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  private async loadWithRetry(window: BrowserWindow, url: string, attempts = 12): Promise<void> {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (window.isDestroyed()) return
      try {
        await window.loadURL(url)
        return
      } catch (error) {
        if (attempt === attempts) throw error
        console.warn(
          `[window] dev server not reachable yet (${attempt}/${attempts}): ${
            error instanceof Error ? error.message : String(error)
          }`
        )
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
  }
}
