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
export function BrowserPanel({ width }: { width: number | string }) {
  const browser = useAppStore((state) => state.browser)
  const browserCommand = useAppStore((state) => state.browserCommand)
  const chooseFile = useAppStore((state) => state.chooseFile)
  const cancelFileChooser = useAppStore((state) => state.cancelFileChooser)
  const collapsed = useAppStore((state) => state.browserCollapsed)
  const maximized = useAppStore((state) => state.browserMaximized)
  const toggleCollapsed = useAppStore((state) => state.toggleBrowserCollapsed)
  const toggleMaximized = useAppStore((state) => state.toggleBrowserMaximized)

  const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId) ?? null
  const chooser = browser.fileChooser

  const panelClass = [
    'browser-panel',
    collapsed ? 'is-collapsed' : '',
    maximized && !collapsed ? 'is-maximized' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section className={panelClass} style={{ width }}>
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
        {chooser && (
          <div className="file-chooser-bar" role="status" title={chooser.accept || '任意文件'}>
            <div className="file-chooser-text">
              <strong>网页请求选择文件</strong>
              <span>
                {describeAccept(chooser.accept)}
                {chooser.multiple ? '（可多选）' : ''} ·{' '}
                {chooser.fillable ? '选择后智能体会自动继续' : '请在网页内手动选择文件'}
              </span>
            </div>
            {chooser.fillable && (
              <button
                type="button"
                className="file-chooser-primary"
                onClick={() => chooseFile(chooser.tabId)}
              >
                选择文件…
              </button>
            )}
            <button type="button" onClick={() => cancelFileChooser(chooser.tabId)}>
              取消
            </button>
          </div>
        )}
        <WebviewHost />
        <StatusBar browser={browser} />
      </div>
    </section>
  )
}

/** Human label for the input's accept attribute; raw value stays in the tooltip. */
function describeAccept(accept: string): string {
  if (!accept) return '任意文件'
  const tokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)
  if (tokens.some((token) => token === 'image/*' || token.startsWith('image/'))) return '图片'
  if (tokens.some((token) => token === 'video/*' || token.startsWith('video/'))) return '视频'
  if (tokens.some((token) => token === 'audio/*' || token.startsWith('audio/'))) return '音频'
  if (tokens.some((token) => token === 'application/pdf' || token === '.pdf')) return 'PDF'
  return tokens.join('、')
}
