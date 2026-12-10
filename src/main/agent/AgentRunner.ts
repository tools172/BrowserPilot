import { MAX_AGENT_STEPS } from '@shared/defaults'
import type { AgentStatus, ChatMessage, ChatStreamEvent, Session } from '@shared/types'
import type { BrowserService } from '../browser/BrowserService'
import type { SettingsStore } from '../config/SettingsStore'
import { OpenAiCompatibleClient } from '../llm/OpenAiCompatibleClient'
import type { LlmMessage } from '../llm/types'
import type { SessionStore } from '../sessions/SessionStore'
import { newId } from '../util/ids'
import { buildSystemPrompt } from './systemPrompt'
import type { ToolRegistry } from './tools/ToolRegistry'

export interface AgentRunnerDeps {
  settings: SettingsStore
  sessions: SessionStore
  browser: BrowserService
  tools: ToolRegistry
  emit: (event: ChatStreamEvent) => void
}

/**
 * The agent loop: stream a completion, execute any requested tools, feed the
 * results back, repeat until the model stops asking for tools.
 *
 * All I/O stays in the main process (API key, sessions, browser control); the
 * renderer only consumes `ChatStreamEvent`s.
 */
export class AgentRunner {
  private readonly controllers = new Map<string, AbortController>()
  private readonly active = new Set<string>()

  constructor(private readonly deps: AgentRunnerDeps) {}

  isRunning(sessionId: string): boolean {
    return this.active.has(sessionId)
  }

  abort(sessionId: string): void {
    this.controllers.get(sessionId)?.abort()
  }

  /** Starts a turn; streaming progress is delivered through `emit`. */
  send(sessionId: string, text: string): void {
    if (this.active.has(sessionId)) throw new Error('this conversation is already generating a reply')
    if (!this.deps.sessions.get(sessionId)) throw new Error(`unknown session: ${sessionId}`)

    const controller = new AbortController()
    this.active.add(sessionId)
    this.controllers.set(sessionId, controller)

    void this.run(sessionId, text, controller.signal).finally(() => {
      this.active.delete(sessionId)
      this.controllers.delete(sessionId)
      this.status(sessionId, 'idle', '')
      this.deps.emit({ type: 'done', sessionId })
      void this.deps.sessions.flush()
    })
  }

  private async run(sessionId: string, userText: string, signal: AbortSignal): Promise<void> {
    const session = this.deps.sessions.get(sessionId)
    if (!session) return

    const client = new OpenAiCompatibleClient(this.deps.settings.get().llm)

    const userMessage: ChatMessage = {
      id: newId('msg'),
      role: 'user',
      content: userText,
      createdAt: Date.now()
    }
    this.deps.sessions.appendMessage(sessionId, userMessage)
    this.deps.emit({ type: 'message', sessionId, message: userMessage })

    const title = this.deps.sessions.ensureTitle(sessionId, userText)
    if (title) this.deps.emit({ type: 'session-title', sessionId, title })

    try {
      for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
        if (signal.aborted) throw new AbortError()

        this.status(sessionId, 'thinking', step === 0 ? '正在思考…' : '正在分析工具结果…')

        const assistant: ChatMessage = {
          id: newId('msg'),
          role: 'assistant',
          content: '',
          createdAt: Date.now()
        }
        this.deps.emit({ type: 'message', sessionId, message: assistant })

        const result = await client.streamChat({
          messages: this.buildMessages(session),
          tools: this.deps.tools.definitions(),
          signal,
          onText: (delta) => {
            this.deps.emit({ type: 'delta', sessionId, messageId: assistant.id, text: delta })
          }
        })

        const toolCalls = result.toolCalls
        assistant.content = result.content
        if (toolCalls.length > 0) {
          assistant.toolCalls = toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            arguments: call.arguments
          }))
        }

        this.deps.sessions.appendMessage(sessionId, assistant)
        this.deps.emit({ type: 'message', sessionId, message: assistant })

        if (toolCalls.length === 0) return

        for (const call of toolCalls) {
          if (signal.aborted) throw new AbortError()

          this.status(sessionId, 'tools', `调用 ${call.name}`)
          const outcome = await this.deps.tools.invoke(call.name, call.arguments)

          const toolMessage: ChatMessage = {
            id: newId('msg'),
            role: 'tool',
            content: outcome.content,
            toolCallId: call.id,
            toolName: call.name,
            createdAt: Date.now(),
            ...(outcome.isError ? { error: 'tool_error' } : {})
          }
          this.deps.sessions.appendMessage(sessionId, toolMessage)
          this.deps.emit({ type: 'message', sessionId, message: toolMessage })
        }
      }

      this.appendSystemNote(sessionId, '已达到单轮工具调用上限，先停在这里。需要继续请再发一条消息。')
    } catch (error) {
      if (isAbortError(error)) {
        this.appendSystemNote(sessionId, '（已停止生成）')
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      this.deps.emit({ type: 'error', sessionId, error: message })
      this.appendSystemNote(sessionId, `请求失败：${message}`, true)
    }
  }

  private appendSystemNote(sessionId: string, text: string, isError = false): void {
    const message: ChatMessage = {
      id: newId('msg'),
      role: 'assistant',
      content: text,
      createdAt: Date.now(),
      ...(isError ? { error: 'request_failed' } : {})
    }
    this.deps.sessions.appendMessage(sessionId, message)
    this.deps.emit({ type: 'message', sessionId, message })
  }

  private status(sessionId: string, phase: AgentStatus['phase'], text: string): void {
    this.deps.emit({ type: 'status', sessionId, status: { phase, text } })
  }

  /** Maps the persisted session to the OpenAI wire format. */
  private buildMessages(session: Session): LlmMessage[] {
    const messages: LlmMessage[] = [
      { role: 'system', content: buildSystemPrompt(this.deps.browser.getState()) }
    ]

    for (const message of session.messages) {
      if (message.error && message.role === 'assistant' && !message.content) continue

      switch (message.role) {
        case 'user':
          messages.push({ role: 'user', content: message.content })
          break
        case 'assistant': {
          const toolCalls = message.toolCalls?.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: call.arguments }
          }))
          messages.push({
            role: 'assistant',
            content: message.content || (toolCalls?.length ? null : ''),
            ...(toolCalls?.length ? { tool_calls: toolCalls } : {})
          })
          break
        }
        case 'tool':
          messages.push({
            role: 'tool',
            content: message.content || '(empty result)',
            tool_call_id: message.toolCallId,
            ...(message.toolName ? { name: message.toolName } : {})
          })
          break
        default:
          break
      }
    }

    return messages
  }
}

class AbortError extends Error {
  constructor() {
    super('aborted')
    this.name = 'AbortError'
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'aborted')
}
