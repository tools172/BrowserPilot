import type { AgentBudget } from '@shared/types'
import type { ChatResult, LlmMessage } from '../llm/types'

/** Why a turn stopped. `done` = the model answered on its own. */
export type TurnStopReason = 'done' | 'tokens' | 'duration' | 'steps'

/** A limit that stopped the turn (everything except `done`). */
export type ExhaustedLimit = Exclude<TurnStopReason, 'done'>

/**
 * Accounts for what one user turn has consumed and decides when to stop.
 *
 * The old design capped a turn at a fixed number of steps (40), which has
 * nothing to do with how hard the task is: a simple task finishes in 3–8 steps,
 * while "find the post entry" can burn 40 steps on trial and error alone. The
 * budget instead measures what actually costs money/time — tokens and wall
 * clock — and keeps a generous step cap only as a last-resort loop guard.
 *
 * Token counts come from the provider's `usage` when it reports one; otherwise
 * they are estimated from the text we send and receive. The estimate is meant
 * to bound cost, not to reproduce the tokenizer exactly.
 */
export class TurnBudget {
  private readonly startedAt = Date.now()
  private steps = 0
  private tokens = 0

  constructor(readonly limits: AgentBudget) {}

  get step(): number {
    return this.steps
  }

  get spentTokens(): number {
    return this.tokens
  }

  get elapsedMs(): number {
    return Date.now() - this.startedAt
  }

  /** Counts one model round-trip; call right before the request. */
  beginStep(): void {
    this.steps += 1
  }

  /**
   * Adds the cost of one exchange: prompt + completion, using the provider's
   * `usage` when present and the local estimate otherwise.
   */
  recordExchange(messages: LlmMessage[], result: ChatResult): void {
    const prompt = result.usage?.promptTokens ?? estimatePromptTokens(messages)
    const completion = result.usage?.completionTokens ?? estimateCompletionTokens(result)
    this.tokens += Math.max(0, prompt) + Math.max(0, completion)
  }

  /** The limit that is exhausted right now, or null while the turn may go on. */
  exhausted(): ExhaustedLimit | null {
    if (this.limits.maxSteps > 0 && this.steps >= this.limits.maxSteps) return 'steps'
    if (this.limits.maxDurationMs > 0 && this.elapsedMs >= this.limits.maxDurationMs) return 'duration'
    if (this.limits.maxTokens > 0 && this.tokens >= this.limits.maxTokens) return 'tokens'
    return null
  }

  /** The system note appended to the chat when a limit stopped the turn. */
  describeStop(reason: ExhaustedLimit): string {
    switch (reason) {
      case 'tokens':
        return `本轮已达到 token 预算（约 ${formatTokens(this.tokens)} / ${formatTokens(this.limits.maxTokens)}），先停在这里。需要继续请再发一条消息。`
      case 'duration':
        return `本轮已运行约 ${Math.max(1, Math.round(this.elapsedMs / 60_000))} 分钟，达到时间预算，先停在这里。需要继续请再发一条消息。`
      case 'steps':
        return `本轮已达到步数兜底上限（${this.limits.maxSteps} 步），先停在这里。需要继续请再发一条消息。`
    }
  }
}

/** Rough token count: CJK ≈ 0.6 token/char, other text ≈ 1 token per 3.5 chars. */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) > 0x2e7f) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk * 0.6 + other / 3.5)
}

/** Prompt tokens of one request: message contents, tool names and arguments. */
export function estimatePromptTokens(messages: LlmMessage[]): number {
  let total = 0
  for (const message of messages) {
    total += 4
    total += estimateTokens(message.content ?? '')
    if (message.name) total += estimateTokens(message.name)
    if (message.tool_calls) {
      for (const call of message.tool_calls) {
        total += estimateTokens(call.function.name)
        total += estimateTokens(call.function.arguments)
        total += 8
      }
    }
  }
  return total
}

/** Completion tokens of one response: text plus the tool-call JSON it emitted. */
export function estimateCompletionTokens(result: ChatResult): number {
  let total = estimateTokens(result.content)
  for (const call of result.toolCalls) {
    total += estimateTokens(call.name) + estimateTokens(call.arguments) + 8
  }
  return total
}

/** "12.3 万" for big counts, plain numbers below 10k. */
export function formatTokens(tokens: number): string {
  if (tokens >= 10_000) return `${Math.round(tokens / 1000) / 10} 万`
  return `${Math.round(tokens)}`
}
