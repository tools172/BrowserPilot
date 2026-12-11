import { useEffect, useMemo, useRef, useState } from 'react'
import { BrowserPanel } from './components/BrowserPanel'
import { ChatPanel } from './components/ChatPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { Splitter } from './components/Splitter'
import { UpdateDialog } from './components/UpdateDialog'
import { useAppStore } from './store/appStore'
import {
  DEFAULT_BROWSER_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  clampBrowserWidth,
  clampSidebarWidth,
  fitPaneWidths,
  type PaneKind,
  type PaneLayoutInput
} from './store/layout'

export default function App() {
  const init = useAppStore((state) => state.init)
  const ready = useAppStore((state) => state.ready)
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed)
  const browserCollapsed = useAppStore((state) => state.browserCollapsed)
  const browserMaximized = useAppStore((state) => state.browserMaximized)
  const sidebarWidth = useAppStore((state) => state.sidebarWidth)
  const browserWidth = useAppStore((state) => state.browserWidth)
  const setSidebarWidth = useAppStore((state) => state.setSidebarWidth)
  const setBrowserWidth = useAppStore((state) => state.setBrowserWidth)

  const shellRef = useRef<HTMLDivElement>(null)
  const [shellWidth, setShellWidth] = useState(() => window.innerWidth)
  const dragOrigin = useRef<{ kind: PaneKind; width: number } | null>(null)

  useEffect(() => {
    void init()
  }, [init])

  // 窗口宽度变化后重新分配：两栏按设定值显示，放不下时先收右栏、再收左栏。
  // 设定值本身不改写，所以窗口重新变宽后会自己恢复。
  useEffect(() => {
    const element = shellRef.current
    if (!element) return

    const measure = (): void => setShellWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const layout = useMemo(
    () =>
      fitPaneWidths({
        shellWidth,
        sidebarWidth,
        browserWidth,
        sidebarCollapsed,
        browserCollapsed
      }),
    [shellWidth, sidebarWidth, browserWidth, sidebarCollapsed, browserCollapsed]
  )

  /** 拖动时的上下限要用"当前状态"算，所以每次从 store 现取，而不是用渲染闭包里的值。 */
  const currentPaneInput = (): PaneLayoutInput => {
    const state = useAppStore.getState()
    return {
      shellWidth,
      sidebarWidth: state.sidebarWidth,
      browserWidth: state.browserWidth,
      sidebarCollapsed: state.sidebarCollapsed,
      browserCollapsed: state.browserCollapsed
    }
  }

  /**
   * 拖拽起点用"屏幕上实际的宽度"，不是 store 里的设定值：窗口太窄时设定值会被临时收窄，
   * 这时候从设定值起算会让面板跳一下。键盘 ←/→ 也走这条路，所以每次都是所见即所得。
   */
  const startResize = (kind: PaneKind): void => {
    dragOrigin.current = {
      kind,
      width: kind === 'sidebar' ? layout.sidebar : layout.browser
    }
  }

  const resize = (kind: PaneKind, deltaX: number): void => {
    const origin = dragOrigin.current
    if (!origin || origin.kind !== kind) return

    // 左栏向右拖变宽，右栏向左拖变宽（往中间挤就是缩小本身）。
    const candidate = kind === 'sidebar' ? origin.width + deltaX : origin.width - deltaX
    if (kind === 'sidebar') setSidebarWidth(clampSidebarWidth(candidate, currentPaneInput()))
    else setBrowserWidth(clampBrowserWidth(candidate, currentPaneInput()))
  }

  const persistLayout = (): void => {
    useAppStore.getState().persistLayout()
  }

  const resetSidebarWidth = (): void => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
    persistLayout()
  }

  const resetBrowserWidth = (): void => {
    setBrowserWidth(DEFAULT_BROWSER_WIDTH)
    persistLayout()
  }

  const maximized = browserMaximized && !browserCollapsed
  const shellClass = ['app-shell', maximized ? 'is-browser-maximized' : ''].filter(Boolean).join(' ')

  // 折叠成窄条时的宽度已经在 fitPaneWidths 里换成了 COLLAPSED_WIDTH。
  const sidebarPaneWidth = layout.sidebar
  const browserPaneWidth = maximized ? '100%' : layout.browser

  return (
    <div className={shellClass} ref={shellRef}>
      <Sidebar width={sidebarPaneWidth} />
      {!sidebarCollapsed && !maximized && (
        <Splitter
          label="调整会话列表宽度"
          onDragStart={() => startResize('sidebar')}
          onDrag={(deltaX) => resize('sidebar', deltaX)}
          onDragEnd={persistLayout}
          onReset={resetSidebarWidth}
        />
      )}
      <ChatPanel />
      {!browserCollapsed && !maximized && (
        <Splitter
          label="调整浏览器宽度"
          onDragStart={() => startResize('browser')}
          onDrag={(deltaX) => resize('browser', deltaX)}
          onDragEnd={persistLayout}
          onReset={resetBrowserWidth}
        />
      )}
      <BrowserPanel width={browserPaneWidth} />
      <SettingsDialog />
      <UpdateDialog />
      {!ready && <div className="boot">正在启动…</div>}
    </div>
  )
}
