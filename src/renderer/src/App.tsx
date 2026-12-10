import { useEffect } from 'react'
import { BrowserPanel } from './components/BrowserPanel'
import { ChatPanel } from './components/ChatPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { useAppStore } from './store/appStore'

export default function App() {
  const init = useAppStore((state) => state.init)
  const ready = useAppStore((state) => state.ready)

  useEffect(() => {
    void init()
  }, [init])

  return (
    <div className="app-shell">
      <Sidebar />
      <ChatPanel />
      <BrowserPanel />
      <SettingsDialog />
      {!ready && <div className="boot">正在启动…</div>}
    </div>
  )
}
