import { useState } from 'react'
import type { ChatToolCall } from '@shared/types'
import { summarizeJson } from '../utils/format'

const TOOL_LABELS: Record<string, string> = {
  browser_tabs: '查看标签页',
  browser_state: '读取页面状态',
  browser_open_tab: '新建标签页',
  browser_close_tab: '关闭标签页',
  browser_switch_tab: '切换标签页',
  browser_navigate: '打开网址',
  browser_history: '前进 / 后退',
  browser_snapshot: '扫描页面',
  browser_read: '读取页面正文',
  browser_click: '点击元素',
  browser_type: '输入内容',
  browser_scroll: '滚动页面',
  browser_wait: '等待页面',
  browser: '浏览器操作'
}

interface Props {
  call: ChatToolCall
  result?: { content: string; error?: string }
}

export function ToolCallBlock({ call, result }: Props) {
  const [open, setOpen] = useState(false)
  const status = !result ? 'running' : result.error ? 'error' : 'ok'

  return (
    <div className={`tool-call is-${status}`}>
      <button type="button" className="tool-head" onClick={() => setOpen((value) => !value)}>
        <span className="tool-status" />
        <span className="tool-name">{TOOL_LABELS[call.name] ?? call.name}</span>
        <span className="tool-args">{summarizeJson(call.arguments)}</span>
        <span className="tool-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && <pre className="tool-output">{result ? result.content : '执行中…'}</pre>}
    </div>
  )
}
