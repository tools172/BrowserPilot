import { useEffect, useRef, useState } from 'react'
import type { BrowserCommand, BrowserTabInfo } from '@shared/types'
import { DownloadButton } from './DownloadButton'

interface Props {
  activeTab: BrowserTabInfo | null
  maximized: boolean
  onCommand: (command: BrowserCommand) => void
  onToggleMaximize: () => void
  onCollapse: () => void
}

export function BrowserToolbar({
  activeTab,
  maximized,
  onCommand,
  onToggleMaximize,
  onCollapse
}: Props) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (document.activeElement === inputRef.current) return
    const url = activeTab?.url ?? ''
    setDraft(url === 'about:blank' ? '' : url)
  }, [activeTab?.url, activeTab?.id])

  const go = (): void => {
    const value = draft.trim()
    if (!value) return
    onCommand({ type: 'navigate', url: value })
    inputRef.current?.blur()
  }

  return (
    <div className="browser-toolbar">
      <button
        type="button"
        className="toolbar-button"
        title="后退"
        disabled={!activeTab?.canGoBack}
        onClick={() => onCommand({ type: 'back' })}
      >
        ←
      </button>
      <button
        type="button"
        className="toolbar-button"
        title="前进"
        disabled={!activeTab?.canGoForward}
        onClick={() => onCommand({ type: 'forward' })}
      >
        →
      </button>
      {activeTab?.loading ? (
        <button type="button" className="toolbar-button" title="停止加载" onClick={() => onCommand({ type: 'stop' })}>
          ✕
        </button>
      ) : (
        <button type="button" className="toolbar-button" title="刷新" onClick={() => onCommand({ type: 'reload' })}>
          ⟳
        </button>
      )}

      <form
        className="address-form"
        onSubmit={(event) => {
          event.preventDefault()
          go()
        }}
      >
        <input
          ref={inputRef}
          className="address-input"
          value={draft}
          spellCheck={false}
          placeholder="输入网址或搜索关键词，回车访问"
          onChange={(event) => setDraft(event.target.value)}
        />
        {draft && (
          <button type="button" className="address-clear" title="清空" onClick={() => setDraft('')}>
            ✕
          </button>
        )}
      </form>

      <button type="button" className="toolbar-go" onClick={go}>
        访问
      </button>

      <DownloadButton />

      <span className="toolbar-divider" />

      <button
        type="button"
        className="toolbar-button"
        title={maximized ? '还原窗口' : '铺满窗口'}
        onClick={onToggleMaximize}
      >
        {maximized ? '⤡' : '⤢'}
      </button>
      <button type="button" className="toolbar-button" title="收起浏览器" onClick={onCollapse}>
        »
      </button>
    </div>
  )
}
