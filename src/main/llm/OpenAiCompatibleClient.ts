import type { LlmProbeResult, LlmSettings } from '@shared/types'
import type { ChatResult, StreamChatOptions, TokenUsage, ToolCallRequest } from './types'
import { llmFetch } from './httpTransport'

interface DeltaToolCall {
  index?: number
  id?: string
  function?: { name?: string; arguments?: string }
}

interface CompletionChunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: DeltaToolCall[] }
    message?: { content?: string | null; tool_calls?: DeltaToolCall[] }
    finish_reason?: string | null
  }>
  /** Sent by some OpenAI-compatible gateways (and by DeepSeek with `include_usage`). */
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  error?: { message?: string }
}

/**
 * Minimal OpenAI-compatible client (works with DeepSeek, OpenAI, Ollama,
 * OpenRouter, vLLM, ...). Streaming SSE, tool calls, abort support.
 *
 * 传输层见 `httpTransport.ts`：默认走 Chromium 网络栈，避免 Node TLS 栈
 * 在某些网络下被 TLS 指纹识别直接重置。
 */
export class OpenAiCompatibleClient {
  constructor(private readonly settings: LlmSettings) {}

  static resolveEndpoint(baseUrl: string): string {
    const trimmed = (baseUrl || '').trim().replace(/\/+$/, '')
    if (!trimmed) throw new Error('base URL is empty')
    if (/\/chat\/completions$/.test(trimmed)) return trimmed
    return `${trimmed}/chat/completions`
  }

  /**
   * DeepSeek 的思考模式默认开启（effort=high），而思考模式有两个副作用：
   * temperature 无效；带 tools 的请求必须把上一轮的 `reasoning_content` 原样回传，
   * 否则 400（见 https://api-docs.deepseek.com/guides/thinking_mode/）。
   *
   * 本应用是多步工具调用场景，默认显式关闭思考模式——既省时省 token，
   * 也让 temperature 真正生效；非 DeepSeek 供应商不发这个字段（会 400）。
   */
  static supportsThinkingSwitch(settings: LlmSettings): boolean {
    return /deepseek/i.test(settings.modelId) || /deepseek/i.test(settings.baseUrl)
  }

  async streamChat(options: StreamChatOptions): Promise<ChatResult> {
    const { messages, tools, signal, onText } = options
    const response = await llmFetch(OpenAiCompatibleClient.resolveEndpoint(this.settings.baseUrl), {
      method: 'POST',
      headers: this.headers(),
      signal,
      body: JSON.stringify({
        model: this.settings.modelId,
        messages,
        stream: true,
        temperature: this.settings.temperature,
        max_tokens: this.settings.maxTokens,
        ...(OpenAiCompatibleClient.supportsThinkingSwitch(this.settings)
          ? { thinking: { type: 'disabled' } }
          : {}),
        ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {})
      })
    })

    if (!response.ok) {
      throw new Error(await describeHttpError(response))
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      // Some gateways ignore `stream: true`.
      return parseCompletion(await response.json(), onText)
    }

    return this.readStream(response, onText)
  }

  async probe(): Promise<LlmProbeResult> {
    const startedAt = Date.now()
    try {
      const result = await this.streamChat({
        messages: [{ role: 'user', content: 'ping' }]
      })
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        message: `连接成功，模型返回：${(result.content || '(empty)').slice(0, 40)}`
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.settings.apiKey) headers.Authorization = `Bearer ${this.settings.apiKey}`
    return headers
  }

  private async readStream(
    response: Response,
    onText?: (delta: string) => void
  ): Promise<ChatResult> {
    if (!response.body) throw new Error('the model returned an empty response body')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const accumulator = new ToolCallAccumulator()

    let buffer = ''
    let content = ''
    let finishReason: string | null = null
    let usage: TokenUsage | null = null

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })

        let newlineIndex = buffer.indexOf('\n')
        while (newlineIndex >= 0) {
          const line = buffer.slice(0, newlineIndex).trim()
          buffer = buffer.slice(newlineIndex + 1)
          newlineIndex = buffer.indexOf('\n')

          if (!line || line.startsWith(':')) continue
          if (!line.startsWith('data:')) continue

          const payload = line.slice(5).trim()
          if (payload === '[DONE]') continue

          const chunk = safeParse<CompletionChunk>(payload)
          if (!chunk) continue
          if (chunk.error?.message) throw new Error(chunk.error.message)
          // Usage often arrives in a chunk without choices — read it first.
          usage = readUsage(chunk) ?? usage

          const choice = chunk.choices?.[0]
          if (!choice) continue

          const delta = choice.delta ?? choice.message
          const text = delta?.content
          if (typeof text === 'string' && text.length > 0) {
            content += text
            onText?.(text)
          }
          if (delta?.tool_calls) accumulator.push(delta.tool_calls)
          if (choice.finish_reason) finishReason = choice.finish_reason
        }
      }
    } finally {
      reader.releaseLock()
    }

    return { content, toolCalls: accumulator.result(), finishReason, usage }
  }
}

/** Re-assembles tool calls that arrive split across many stream chunks. */
class ToolCallAccumulator {
  private readonly calls = new Map<number, { id: string; name: string; arguments: string }>()

  push(deltas: DeltaToolCall[]): void {
    for (const delta of deltas) {
      const index = delta.index ?? 0
      const current = this.calls.get(index) ?? { id: '', name: '', arguments: '' }
      if (delta.id) current.id = delta.id
      if (delta.function?.name) current.name += delta.function.name
      if (delta.function?.arguments) current.arguments += delta.function.arguments
      this.calls.set(index, current)
    }
  }

  result(): ToolCallRequest[] {
    return [...this.calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, call]) => call.name.length > 0)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: call.arguments || '{}'
      }))
  }
}

function parseCompletion(body: unknown, onText?: (delta: string) => void): ChatResult {
  const chunk = body as CompletionChunk
  const choice = chunk.choices?.[0]
  const content = choice?.message?.content ?? ''
  if (content) onText?.(content)
  const accumulator = new ToolCallAccumulator()
  if (choice?.message?.tool_calls) accumulator.push(choice.message.tool_calls)
  return {
    content,
    toolCalls: accumulator.result(),
    finishReason: choice?.finish_reason ?? null,
    usage: readUsage(chunk)
  }
}

/** Normalises a provider `usage` object; null when it is missing or empty. */
function readUsage(chunk: CompletionChunk): TokenUsage | null {
  const usage = chunk.usage
  if (!usage) return null
  const prompt = Number(usage.prompt_tokens ?? 0)
  const completion = Number(usage.completion_tokens ?? 0)
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return null
  if (prompt <= 0 && completion <= 0) return null
  return { promptTokens: prompt, completionTokens: completion }
}

async function describeHttpError(response: Response): Promise<string> {
  let detail = ''
  try {
    detail = (await response.text()).slice(0, 600)
  } catch {
    /* ignore */
  }
  return `HTTP ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`
}

function safeParse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}
