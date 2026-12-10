import { useEffect, useRef, useState } from 'react'
import { BROWSER_PARTITION } from '@shared/defaults'
import { useAppStore } from '../../store/appStore'

/** Structural type for Electron's `<webview>` element. */
interface WebviewElement extends HTMLElement {
  getWebContentsId(): number
  getURL(): string
  loadURL(url: string): Promise<void>
  reload(): void
  stop(): void
  canGoBack(): boolean
  goBack(): void
  canGoForward(): boolean
  goForward(): void
}

const PARTITION = BROWSER_PARTITION

/**
 * Mounts the `<webview>` elements for the current backend.
 *
 * The webview is created imperatively (not via JSX) because its lifecycle and
 * DOM events are imperative by nature, and because the native backend must be
 * able to replace this component without touching anything else.
 */
export function WebviewHost() {
  const browser = useAppStore((state) => state.browser)
  const viewportRef = useRef<HTMLDivElement>(null)

  // Native backends position their own view, so they need our viewport rect.
  useEffect(() => {
    const element = viewportRef.current
    if (!element) return

    const report = (): void => {
      const rect = element.getBoundingClientRect()
      window.api.browser.reportBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      })
    }

    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [])

  const isEmpty = browser.tabs.length === 0

  return (
    <div className="browser-viewport" ref={viewportRef}>
      {browser.backend === 'webview'
        ? browser.tabs.map((tab) => (
            <WebviewSlot
              key={tab.id}
              tabId={tab.id}
              url={tab.url}
              visible={tab.id === browser.activeTabId}
            />
          ))
        : !isEmpty && (
            <div className="native-surface">
              <span>页面由 WebContentsView 原生视图渲染</span>
            </div>
          )}

      {isEmpty && (
        <div className="browser-empty">
          <div className="browser-empty-mark">◎</div>
          <p>还没有标签页</p>
          <span>点击 ＋ 新建，或直接让智能体打开一个网址</span>
        </div>
      )}
    </div>
  )
}

function WebviewSlot({ tabId, url, visible }: { tabId: string; url: string; visible: boolean }) {
  // Captured once: later url changes come from real navigations, not from props.
  const [initialUrl] = useState(url)
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const webview = document.createElement('webview') as WebviewElement
    webview.className = 'webview'
    webview.setAttribute('src', initialUrl)
    webview.setAttribute('partition', PARTITION)
    webview.setAttribute('allowpopups', '')

    const reportGuest = (): void => {
      try {
        window.api.browser.attach(tabId, webview.getWebContentsId())
      } catch {
        /* the element is not attached yet */
      }
    }

    webview.addEventListener('dom-ready', reportGuest)
    host.appendChild(webview)

    return () => {
      webview.removeEventListener('dom-ready', reportGuest)
      webview.remove()
    }
  }, [tabId, initialUrl])

  return <div ref={hostRef} className="webview-slot" style={{ display: visible ? 'flex' : 'none' }} />
}
