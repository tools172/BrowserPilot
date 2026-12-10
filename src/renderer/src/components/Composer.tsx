import { useEffect, useRef, useState } from 'react'

interface Props {
  streaming: boolean
  onSend: (text: string) => void
  onAbort: () => void
}

export function Composer({ streaming, onSend, onAbort }: Props) {
  const [value, setValue] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 208)}px`
  }, [value])

  const submit = (): void => {
    const text = value.trim()
    if (!text || streaming) return
    setValue('')
    onSend(text)
  }

  return (
    <div className="composer">
      {/* 按钮放在输入框的同一行里，用 flex-end 对齐：单行时贴着文字底边，
          多行时跟着最后一行，不再靠固定的 bottom 偏移"悬"在半空。 */}
      <div className="composer-row">
        <textarea
          ref={textareaRef}
          className="composer-input"
          rows={1}
          value={value}
          placeholder="让我控制右侧浏览器，例如：打开 baidu.com 搜索 Electron 41 的新特性并总结"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
        />

        {streaming ? (
          <button type="button" className="composer-button is-stop" onClick={onAbort} title="停止生成">
            ■
          </button>
        ) : (
          <button
            type="button"
            className="composer-button"
            onClick={submit}
            disabled={value.trim().length === 0}
            title="发送 (Enter)"
          >
            ↑
          </button>
        )}
      </div>

      <div className="composer-hint">Enter 发送 · Shift + Enter 换行</div>
    </div>
  )
}
