import type { AgentStatus, ChatMessage, ChatStreamEvent, Session } from '@shared/types'
import type { BrowserService } from '../browser/BrowserService'
import type { SettingsStore } from '../config/SettingsStore'
import { OpenAiCompatibleClient } from '../llm/OpenAiCompatibleClient'
import type { LlmMessage } from '../llm/types'
import type { SessionStore } from '../sessions/SessionStore'
import { newId } from '../util/ids'
import { buildSystemPrompt } from './systemPrompt'
import type { ToolRegistry } from './tools/ToolRegistry'
import { TurnBudget } from './TurnBudget'

export interface AgentRunnerDeps {
  settings: SettingsStore
  sessions: SessionStore
  browser: BrowserService
  tools: ToolRegistry
  emit: (event: ChatStreamEvent) => void
}

/**
 * The agent loop: stream a completion, execute any requested tools, feed the
 * results back, repeat until the model stops asking for tools — or until the
 * turn's budget (tokens / wall clock / step guard) is exhausted.
 *
 * All I/O stays in the main process (API key, sessions, browser control); the
 * renderer only consumes `ChatStreamEvent`s.
 */
export class AgentRunner {
  private readonly controllers = new Map<string, AbortController>()
  private readonly active = new Set<string>()
  /** Most recent session that sent a turn; used for browser-side app events. */
  private lastSessionId: string | null = null

  constructor(private readonly deps: AgentRunnerDeps) {}

  isRunning(sessionId: string): boolean {
    return this.active.has(sessionId)
  }

  abort(sessionId: string): void {
    this.controllers.get(sessionId)?.abort()
  }

  /**
   * The user picked a file in the app-owned dialog while no turn was running.
   * Start a turn on the last active session so the agent learns about it instead
   * of waiting for the user to type "done".
   */
  notifyUserFileChosen(tabId: string, files: string[]): void {
    if (files.length === 0 || this.active.size > 0) return
    const sessionId = this.lastSessionId
    if (!sessionId || !this.deps.sessions.get(sessionId)) return

    const list = files.map((file) => `- ${file}`).join('\n')
    const text = [
      '[应用事件] 用户已在应用的文件选择框中选择文件，并已自动附加到网页的文件输入框。',
      `标签页：${tabId}`,
      `文件：\n${list}`,
      '',
      '请继续完成之前的任务：先用 browser_state / browser_snapshot 确认页面已经显示文件预览或文件名，再继续下一步；不要重复点击上传按钮。'
    ].join('\n')

    try {
      this.send(sessionId, text)
    } catch {
      /* a turn raced in; its own observations will see the file */
    }
  }

  /** Starts a turn; streaming progress is delivered through `emit`. */
  send(sessionId: string, text: string): void {
    if (this.active.has(sessionId)) throw new Error('this conversation is already generating a reply')
    if (!this.deps.sessions.get(sessionId)) throw new Error(`unknown session: ${sessionId}`)

    this.lastSessionId = sessionId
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

    const settings = this.deps.settings.get()
    const client = new OpenAiCompatibleClient(settings.llm)
    // A user message starts a fresh budget: tokens, wall clock and a step guard.
    const budget = new TurnBudget(settings.agent)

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
      for (;;) {
        const exhausted = budget.exhausted()
        if (exhausted) {
          this.appendSystemNote(sessionId, budget.describeStop(exhausted))
          return
        }
        if (signal.aborted) throw new AbortError()

        budget.beginStep()
        this.status(sessionId, 'thinking', budget.step === 1 ? '正在思考…' : '正在分析工具结果…')

        const assistant: ChatMessage = {
          id: newId('msg'),
          role: 'assistant',
          content: '',
          createdAt: Date.now()
        }
        this.deps.emit({ type: 'message', sessionId, message: assistant })

        const wire = this.buildMessages(session)
        const result = await client.streamChat({
          messages: wire,
          tools: this.deps.tools.definitions(),
          signal,
          onText: (delta) => {
            this.deps.emit({ type: 'delta', sessionId, messageId: assistant.id, text: delta })
          }
        })
        budget.recordExchange(wire, result)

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

          this.status(
            sessionId,
            'tools',
            call.name === 'browser_file_choose' ? '等待用户选择文件…' : `调用 ${call.name}`
          )
          const outcome = await this.deps.tools.invoke(call.name, call.arguments, { signal })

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
