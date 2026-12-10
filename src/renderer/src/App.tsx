import { useEffect } from 'react'
import { BrowserPanel } from './components/BrowserPanel'
import { ChatPanel } from './components/ChatPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { useAppStore } from './store/appStore'

export default function App() {
  const init = useAppStore((state) => state.init)
  const ready = useAppStore((state) => state.ready)
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed)
  const browserCollapsed = useAppStore((state) => state.browserCollapsed)
  const browserMaximized = useAppStore((state) => state.browserMaximized)

  useEffect(() => {
    void init()
  }, [init])

  const shellClass = [
    'app-shell',
    sidebarCollapsed ? 'is-sidebar-collapsed' : '',
    browserCollapsed ? 'is-browser-collapsed' : '',
    browserMaximized && !browserCollapsed ? 'is-browser-maximized' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={shellClass}>
      <Sidebar />
      <ChatPanel />
      <BrowserPanel />
      <SettingsDialog />
      {!ready && <div className="boot">正在启动…</div>}
    </div>
  )
}
