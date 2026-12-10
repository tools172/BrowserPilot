import type { WebContents } from 'electron'
import { MAX_PAGE_TEXT } from '@shared/defaults'
import { pageClick, pageReadText, pageScroll, pageSnapshot, pageType } from './pageScripts'

export interface SnapshotElement {
  ref: number
  tag: string
  text: string
  role?: string
  type?: string
  placeholder?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  href?: string
  /** True for elements we keep despite being invisible (hidden file inputs). */
  hidden?: boolean
}

export interface PageSnapshot {
  url: string
  title: string
  scrollY: number
  scrollHeight: number
  viewportHeight: number
  elements: SnapshotElement[]
}

export interface PageText {
  url: string
  title: string
  text: string
  truncated: boolean
}

export interface ActionResult {
  ok: boolean
  error?: string
  url?: string
  scrollY?: number
  scrollHeight?: number
  viewportHeight?: number
}

/**
 * Automation primitives that run inside a single guest `webContents`.
 * Shared by every backend implementation, so `webview` and `WebContentsView`
 * offer exactly the same agent capabilities.
 */
export class PageAutomation {
  constructor(private readonly wc: WebContents) {}

  snapshot(): Promise<PageSnapshot> {
    return this.run<PageSnapshot>(`(${pageSnapshot.toString()})()`)
  }

  read(maxChars = MAX_PAGE_TEXT): Promise<PageText> {
    const cap = Math.max(500, Math.min(maxChars, MAX_PAGE_TEXT))
    return this.run<PageText>(`(${pageReadText.toString()})(${cap})`)
  }

  click(ref: number): Promise<ActionResult> {
    return this.run<ActionResult>(`(${pageClick.toString()})(${Number(ref)})`)
  }

  type(ref: number, text: string, submit = false): Promise<ActionResult> {
    return this.run<ActionResult>(
      `(${pageType.toString()})(${Number(ref)},${JSON.stringify(text)},${submit ? 'true' : 'false'})`
    )
  }

  /**
   * Attaches a local file to an `<input type="file">` identified by `ref`.
   *
   * JS 不能给 file input 赋值（安全限制），所以这里走 DevTools 协议：
   * `Runtime.evaluate` 拿到元素的 objectId，再 `DOM.setFileInputFiles`。
   * 上传成功后 Chromium 会自动派发 input/change 事件，页面里的预览/校验逻辑照常触发。
   *
   * 限制：只能处理普通文件输入框；自定义上传器、iframe 内的输入框、或已经被
   * DevTools 占用调试通道的页面会失败——调用方应把控制权交还给用户。
   */
  async upload(ref: number, filePath: string): Promise<ActionResult> {
    const wc = this.wc
    if (wc.isDestroyed()) throw new Error('the page is no longer available (tab was closed)')

    const selector = `[data-agent-ref="${Number(ref)}"]`
    const selectorLiteral = JSON.stringify(selector)
    const wasAttached = wc.debugger.isAttached()

    try {
      if (!wasAttached) wc.debugger.attach('1.3')

      const probe = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `(() => {
          const el = document.querySelector(${selectorLiteral});
          if (!el) return 'missing';
          if (!(el instanceof HTMLInputElement) || el.type !== 'file') return 'not-file';
          return 'ok';
        })()`,
        returnByValue: true
      })) as { result?: { value?: unknown } }

      const state = probe.result?.value
      if (state === 'missing') {
        return { ok: false, error: `element ref ${ref} not found, take a new snapshot` }
      }
      if (state !== 'ok') {
        return {
          ok: false,
          error: `ref ${ref} is not a file input; the page may use a custom uploader, ask the user to pick the file manually`
        }
      }

      const handle = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `document.querySelector(${selectorLiteral})`,
        returnByValue: false
      })) as { result?: { objectId?: string } }

      const objectId = handle.result?.objectId
      if (!objectId) {
        return { ok: false, error: `element ref ${ref} is no longer attached, take a new snapshot` }
      }

      await wc.debugger.sendCommand('DOM.enable')
      await wc.debugger.sendCommand('DOM.setFileInputFiles', {
        files: [filePath],
        objectId
      })
      return { ok: true, url: wc.getURL() }
    } catch (error) {
      return {
        ok: false,
        error: `automatic upload failed (${error instanceof Error ? error.message : String(error)}); ask the user to pick the file manually and continue after they confirm`
      }
    } finally {
      if (!wasAttached && wc.debugger.isAttached()) {
        try {
          wc.debugger.detach()
        } catch {
          /* already detached by the runtime */
        }
      }
    }
  }

  scroll(mode: 'by' | 'top' | 'bottom' | 'element', amount = 0, ref: number | null = null): Promise<ActionResult> {
    return this.run<ActionResult>(
      `(${pageScroll.toString()})(${JSON.stringify(mode)},${Number(amount) || 0},${
        ref === null ? 'null' : Number(ref)
      })`
    )
  }

  private async run<T>(code: string): Promise<T> {
    if (this.wc.isDestroyed()) {
      throw new Error('the page is no longer available (tab was closed)')
    }
    return (await this.wc.executeJavaScript(code, true)) as T
  }
}
