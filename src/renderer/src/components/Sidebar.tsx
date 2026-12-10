import { formatRelativeTime } from '../utils/format'
import { useAppStore } from '../store/appStore'

export function Sidebar({ width }: { width: number }) {
  const sessions = useAppStore((state) => state.sessions)
  const activeSessionId = useAppStore((state) => state.activeSessionId)
  const settings = useAppStore((state) => state.settings)
  const collapsed = useAppStore((state) => state.sidebarCollapsed)
  const openSession = useAppStore((state) => state.openSession)
  const newSession = useAppStore((state) => state.newSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const setSettingsOpen = useAppStore((state) => state.setSettingsOpen)
  const toggleSidebar = useAppStore((state) => state.toggleSidebar)

  if (collapsed) {
    return (
      <aside className="sidebar is-collapsed" style={{ width }}>
        <button type="button" className="rail-button" title="展开侧边栏" onClick={toggleSidebar}>
          »
        </button>
        <button type="button" className="rail-button rail-mark" title="BrowserPilot" onClick={toggleSidebar}>
          ◎
        </button>
        <button type="button" className="rail-button" title="新建会话" onClick={() => void newSession()}>
          ＋
        </button>
        <div className="rail-spacer" />
        <button
          type="button"
          className="rail-button"
          title="设置"
          onClick={() => setSettingsOpen(true)}
        >
          ⚙
        </button>
      </aside>
    )
  }

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="brand">
        <div className="brand-mark">◎</div>
        <div className="brand-text">
          <div className="brand-title">BrowserPilot</div>
          <div className="brand-subtitle">内嵌浏览器智能体</div>
        </div>
        <button type="button" className="brand-collapse" title="折叠侧边栏" onClick={toggleSidebar}>
          «
        </button>
      </div>

      <button className="new-session" type="button" onClick={() => void newSession()}>
        <span>＋</span> 新建会话
      </button>

      <div className="session-list">
        {sessions.map((session) => (
          <div
            key={session.id}
            className={`session-item${session.id === activeSessionId ? ' is-active' : ''}`}
            onClick={() => void openSession(session.id)}
          >
            <div className="session-title">{session.title}</div>
            <div className="session-meta">
              {formatRelativeTime(session.updatedAt)} · {session.messageCount} 条
            </div>
            <button
              type="button"
              className="session-delete"
              title="删除会话"
              onClick={(event) => {
                event.stopPropagation()
                void deleteSession(session.id)
              }}
            >
              ✕
            </button>
          </div>
        ))}
        {sessions.length === 0 && <div className="session-empty">还没有会话</div>}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="footer-button" onClick={() => setSettingsOpen(true)}>
          ⚙ 设置
        </button>
        <div className="footer-model" title={settings?.llm.baseUrl}>
          {settings?.llm.modelId || '未配置模型'}
        </div>
      </div>
    </aside>
  )
}
