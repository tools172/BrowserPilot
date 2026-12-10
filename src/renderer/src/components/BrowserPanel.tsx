import { useAppStore } from '../store/appStore'
import { BrowserToolbar } from './browser/BrowserToolbar'
import { StatusBar } from './browser/StatusBar'
import { TabStrip } from './browser/TabStrip'
import { WebviewHost } from './browser/WebviewHost'

export function BrowserPanel() {
  const browser = useAppStore((state) => state.browser)
  const browserCommand = useAppStore((state) => state.browserCommand)

  const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId) ?? null

  return (
    <section className="browser-panel">
      <TabStrip tabs={browser.tabs} activeTabId={browser.activeTabId} onCommand={browserCommand} />
      <BrowserToolbar activeTab={activeTab} onCommand={browserCommand} />
      <WebviewHost />
      <StatusBar browser={browser} />
    </section>
  )
}
