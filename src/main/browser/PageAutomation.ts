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
