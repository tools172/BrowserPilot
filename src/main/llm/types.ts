/** OpenAI Chat Completions wire types (the subset this app uses). */

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool'

export interface LlmToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface LlmMessage {
  role: LlmRole
  content: string | null
  tool_calls?: LlmToolCall[]
  tool_call_id?: string
  name?: string
}

export interface JsonSchema {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
}

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: JsonSchema
  }
}

export interface ChatResult {
  content: string
  toolCalls: ToolCallRequest[]
  finishReason: string | null
}

/** A tool call requested by the model, already de-streamed. */
export interface ToolCallRequest {
  id: string
  name: string
  arguments: string
}

export interface StreamChatOptions {
  messages: LlmMessage[]
  tools?: ToolDefinition[]
  signal?: AbortSignal
  onText?: (delta: string) => void
}
