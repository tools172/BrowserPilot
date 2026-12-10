import type { BrowserCommand, BrowserTabInfo } from '@shared/types'

interface Props {
  tabs: BrowserTabInfo[]
  activeTabId: string | null
  onCommand: (command: BrowserCommand) => void
}

export function TabStrip({ tabs, activeTabId, onCommand }: Props) {
  return (
    <div className="tab-strip">
      <div className="tabs">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={`tab${tab.id === activeTabId ? ' is-active' : ''}`}
            title={tab.url}
            onClick={() => onCommand({ type: 'activate-tab', tabId: tab.id })}
          >
            <span className="tab-icon">
              {tab.loading ? (
                <span className="tab-spinner" />
              ) : tab.faviconUrl ? (
                <img src={tab.faviconUrl} alt="" />
              ) : (
                <span className="tab-globe">◎</span>
              )}
            </span>
            <span className="tab-title">{tab.title || tab.url || '新标签页'}</span>
            <button
              type="button"
              className="tab-close"
              title="关闭标签页"
              onClick={(event) => {
                event.stopPropagation()
                onCommand({ type: 'close-tab', tabId: tab.id })
              }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="tab-new" title="新建标签页" onClick={() => onCommand({ type: 'new-tab' })}>
        ＋
      </button>
    </div>
  )
}
