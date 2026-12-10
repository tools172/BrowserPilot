import { useEffect, useMemo, useRef } from 'react'
import type { AgentStatus, ChatMessage } from '@shared/types'
import { useAppStore } from '../store/appStore'
import { Composer } from './Composer'
import { MessageItem } from './MessageItem'

const SUGGESTIONS = [
  '打开 baidu.com 搜索 Electron 41 的新特性，并总结要点',
  '打开 example.com，读一下页面正文',
  '新标签页打开 news.ycombinator.com，看看前三条新闻'
]

export function ChatPanel() {
  const messages = useAppStore((state) => state.messages)
  const sessions = useAppStore((state) => state.sessions)
  const activeSessionId = useAppStore((state) => state.activeSessionId)
  const status = useAppStore((state) => state.status)
  const streaming = useAppStore((state) => state.streaming)
  const error = useAppStore((state) => state.error)
  const send = useAppStore((state) => state.send)
  const abort = useAppStore((state) => state.abort)
  const dismissError = useAppStore((state) => state.dismissError)

  const listRef = useRef<HTMLDivElement>(null)
  /**
   * 是否跟随到底部。
   * 判定分两步：滚轮/触摸立刻解除跟随（避免流式内容在滚动动画途中把人拽回去），
   * 滚动停止 180ms 后再按"是否停在底部"重新决定，这样滚回底部也能恢复跟随。
   * 不用"位置比较"直接判定，是因为我们自己也会程序化改 scrollTop，会互相打架。
   */
  const pinnedToBottom = useRef(true)
  const scrollSettleTimer = useRef<number | null>(null)
  const activeSession = sessions.find((session) => session.id === activeSessionId)

  useEffect(() => {
    const list = listRef.current
    if (!list) return

    // 用户刚发出一条消息：无论之前翻到哪儿，都回到底部看自己的消息和回复开头。
    const last = messages[messages.length - 1]
    if (last?.role === 'user') pinnedToBottom.current = true

    if (pinnedToBottom.current) list.scrollTop = list.scrollHeight
  }, [messages])

  const handleScroll = (list: HTMLDivElement): void => {
    if (scrollSettleTimer.current !== null) window.clearTimeout(scrollSettleTimer.current)
    scrollSettleTimer.current = window.setTimeout(() => {
      scrollSettleTimer.current = null
      pinnedToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40
    }, 180)
  }

  const toolResults = useMemo(() => {
    const map = new Map<string, ChatMessage>()
    for (const message of messages) {
      if (message.role === 'tool' && message.toolCallId) map.set(message.toolCallId, message)
    }
    return map
  }, [messages])

  return (
    <section className="chat">
      <header className="chat-header">
        <div className="chat-heading">
          <h1>{activeSession?.title ?? '新会话'}</h1>
          <StatusPill status={status} streaming={streaming} />
        </div>
        <div className="chat-hint">智能体只能操作右侧内嵌浏览器</div>
      </header>

      <div
        className="chat-messages"
        ref={listRef}
        onWheel={() => {
          pinnedToBottom.current = false
        }}
        onScroll={(event) => handleScroll(event.currentTarget)}
      >
        {messages.length === 0 ? (
          <div className="empty-chat">
            <div className="empty-mark">◎</div>
            <h2>用对话操控右侧浏览器</h2>
            <p>它可以直接打开网页、点击、输入、翻页，并把结果整理给你。</p>
            <p className="empty-note">针对浏览器控制的专业agent应用，相较通用 Agent 可节省大量token。</p>
            <div className="suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="suggestion"
                  onClick={() => send(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((message) =>
            message.role === 'tool' ? null : (
              <MessageItem key={message.id} message={message} toolResults={toolResults} />
            )
          )
        )}
      </div>

      {error && (
        <div className="error-banner">
          <span className="error-text">{error}</span>
          <button type="button" onClick={dismissError} title="关闭">
            ✕
          </button>
        </div>
      )}

      <Composer streaming={streaming} onSend={send} onAbort={abort} />
    </section>
  )
}

function StatusPill({ status, streaming }: { status: AgentStatus; streaming: boolean }) {
  if (!streaming && !status.text) return <span className="status-pill is-idle">就绪</span>

  return (
    <span className={`status-pill is-${status.phase}`}>
      <span className="spinner" />
      {status.text || '处理中…'}
    </span>
  )
}
