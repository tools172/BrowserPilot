import type { ChatMessage } from '@shared/types'
import { splitLinks } from '../utils/format'
import { ToolCallBlock } from './ToolCallBlock'

interface Props {
  message: ChatMessage
  toolResults: Map<string, ChatMessage>
}

export function MessageItem({ message, toolResults }: Props) {
  if (message.role === 'user') {
    return (
      <div className="message message-user">
        <div className="bubble bubble-user">{message.content}</div>
      </div>
    )
  }

  if (message.role !== 'assistant') return null

  const toolCalls = message.toolCalls ?? []
  const isStreamingPlaceholder = !message.content && toolCalls.length === 0 && !message.error

  return (
    <div className={`message message-assistant${message.error ? ' has-error' : ''}`}>
      <div className="avatar">◎</div>
      <div className="message-body">
        {message.content && <div className="bubble bubble-assistant">{renderRichText(message.content)}</div>}
        {isStreamingPlaceholder && (
          <div className="bubble bubble-assistant is-typing">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
          </div>
        )}
        {toolCalls.length > 0 && (
          <div className="tool-list">
            {toolCalls.map((call) => (
              <ToolCallBlock key={call.id} call={call} result={toolResults.get(call.id)} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function renderRichText(text: string) {
  return (
    <div className="rich-text">
      {splitLinks(text).map((part, index) =>
        part.type === 'link' ? (
          <a
            key={index}
            href={part.value}
            onClick={(event) => {
              event.preventDefault()
              void window.api.app.openExternal(part.value)
            }}
          >
            {part.value}
          </a>
        ) : (
          <span key={index}>{part.value}</span>
        )
      )}
    </div>
  )
}
