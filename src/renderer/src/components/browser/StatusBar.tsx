import type { BrowserState } from '@shared/types'

const BACKEND_LABELS: Record<string, string> = {
  webview: 'webview',
  webcontentsview: 'WebContentsView'
}

export function StatusBar({ browser }: { browser: BrowserState }) {
  const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId)
  const text = browser.statusText || (activeTab?.loading ? '正在加载…' : '就绪')

  return (
    <footer className="browser-status">
      <span className="browser-status-text" title={browser.statusText}>
        {text}
      </span>
      <span className="browser-status-meta">
        {BACKEND_LABELS[browser.backend] ?? browser.backend} · {browser.tabs.length} 个标签页
      </span>
    </footer>
  )
}
