const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

export function formatRelativeTime(timestamp: number): string {
  const delta = Date.now() - timestamp
  if (delta < MINUTE) return '刚刚'
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} 分钟前`
  if (delta < 24 * HOUR) return `${Math.floor(delta / HOUR)} 小时前`

  const date = new Date(timestamp)
  const now = new Date()
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

export function summarizeJson(raw: string, max = 90): string {
  try {
    const parsed = JSON.parse(raw || '{}') as Record<string, unknown>
    const parts = Object.entries(parsed)
      .map(([key, value]) => {
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        return `${key}=${text}`
      })
      .join(' ')
    return truncateText(parts, max)
  } catch {
    return truncateText(raw, max)
  }
}

export function truncateText(text: string, max: number): string {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Splits plain text into text/link segments so urls become clickable. */
export function splitLinks(text: string): Array<{ type: 'text' | 'link'; value: string }> {
  const parts: Array<{ type: 'text' | 'link'; value: string }> = []
  const pattern = /(https?:\/\/[^\s<>"')\]]+)/g
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) parts.push({ type: 'text', value: text.slice(cursor, match.index) })
    parts.push({ type: 'link', value: match[1] })
    cursor = match.index + match[1].length
  }
  if (cursor < text.length) parts.push({ type: 'text', value: text.slice(cursor) })
  return parts
}
