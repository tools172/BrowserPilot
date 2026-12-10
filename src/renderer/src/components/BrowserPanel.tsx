import { useAppStore } from '../store/appStore'
import { BrowserToolbar } from './browser/BrowserToolbar'
import { StatusBar } from './browser/StatusBar'
import { TabStrip } from './browser/TabStrip'
import { WebviewHost } from './browser/WebviewHost'

/**
 * 右侧浏览器面板，三态：正常 / 折叠成窄条 / 铺满窗口。
 *
 * 折叠只影响 CSS 显示，`browser-body` 始终挂载——否则 `<webview>` 会被卸载重建，
 * 页面会被重新加载、滚动位置和表单内容全丢。
 */
export function BrowserPanel() {
  const browser = useAppStore((state) => state.browser)
  const browserCommand = useAppStore((state) => state.browserCommand)
  const collapsed = useAppStore((state) => state.browserCollapsed)
  const maximized = useAppStore((state) => state.browserMaximized)
  const toggleCollapsed = useAppStore((state) => state.toggleBrowserCollapsed)
  const toggleMaximized = useAppStore((state) => state.toggleBrowserMaximized)

  const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId) ?? null

  const panelClass = [
    'browser-panel',
    collapsed ? 'is-collapsed' : '',
    maximized && !collapsed ? 'is-maximized' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section className={panelClass}>
      <div className="browser-rail">
        <button type="button" className="rail-button" title="展开浏览器" onClick={toggleCollapsed}>
          «
        </button>
        <button
          type="button"
          className="rail-button rail-favicon"
          title={activeTab?.title || activeTab?.url || '浏览器'}
          onClick={toggleCollapsed}
        >
          {activeTab?.faviconUrl ? <img src={activeTab.faviconUrl} alt="" /> : '◎'}
          {browser.tabs.length > 1 && <span className="rail-badge">{browser.tabs.length}</span>}
        </button>
        <div className="rail-spacer" />
        <button
          type="button"
          className="rail-button"
          title="新建标签页"
          onClick={() => browserCommand({ type: 'new-tab' })}
        >
          ＋
        </button>
        <button type="button" className="rail-button" title="铺满窗口" onClick={toggleMaximized}>
          ⤢
        </button>
      </div>

      <div className="browser-body">
        <TabStrip tabs={browser.tabs} activeTabId={browser.activeTabId} onCommand={browserCommand} />
        <BrowserToolbar
          activeTab={activeTab}
          maximized={maximized}
          onCommand={browserCommand}
          onToggleMaximize={toggleMaximized}
          onCollapse={toggleCollapsed}
        />
        <WebviewHost />
        <StatusBar browser={browser} />
      </div>
    </section>
  )
}
