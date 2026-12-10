import type { JsonSchema, ToolDefinition } from '../../llm/types'

export interface ToolResult {
  content: string
  isError?: boolean
}

export interface AgentTool {
  definition: ToolDefinition
  /**
   * Wall-clock budget for one call. `0` disables the limit (used by tools that
   * legitimately wait for a human, e.g. the file picker). Defaults to
   * `DEFAULT_TOOL_TIMEOUT_MS`.
   */
  timeoutMs?: number
  execute(args: Record<string, unknown>): Promise<ToolResult>
}

/** One hung tool call must not hang the turn — the user's Stop cannot interrupt it. */
export const DEFAULT_TOOL_TIMEOUT_MS = 60_000

/**
 * Registry of the tools exposed to the model.
 *
 * The agent core never knows which concrete tools exist: it asks for the JSON
 * schema list and dispatches by name, so a new tool only needs to be registered.
 *
 * Every call is bounded: a page that is blocked by a modal dialog, a hung
 * script or a navigation that never settles turns into an error message the
 * model can act on instead of a silent wait.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>()

  register(...tools: AgentTool[]): this {
    for (const tool of tools) this.tools.set(tool.definition.function.name, tool)
    return this
  }

  definitions(): ToolDefinition[] {
    return [...this.tools.values()].map((tool) => tool.definition)
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }

  async invoke(
    name: string,
    rawArguments: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<ToolResult> {
    const tool = this.tools.get(name)
    if (!tool) return { content: `Unknown tool "${name}".`, isError: true }

    let args: Record<string, unknown>
    try {
      args = rawArguments.trim() ? (JSON.parse(rawArguments) as Record<string, unknown>) : {}
    } catch {
      return { content: `Invalid JSON arguments for "${name}": ${rawArguments}`, isError: true }
    }

    const limit = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    try {
      return await raceWithDeadline(tool.execute(args), limit, name, options.signal)
    } catch (error) {
      // A user Stop must end the turn, not become a tool result.
      if (error instanceof Error && error.name === 'AbortError') throw error
      if (error instanceof ToolTimeoutError) {
        return {
          content: [
            `${error.message}`,
            'The page may be blocked by a modal dialog, a hung script, or a navigation that never finished.',
            'Next: browser_state to see where you are; if the tab is stuck, browser_history reload (or browser_navigate) and retry once. Do not repeat the same call unchanged.'
          ].join('\n'),
          isError: true
        }
      }
      return { content: error instanceof Error ? error.message : String(error), isError: true }
    }
  }
}

class ToolTimeoutError extends Error {
  constructor(name: string, ms: number) {
    const shown = ms >= 1000 ? `${Math.round(ms / 100) / 10}s` : `${ms}ms`
    super(`Tool "${name}" timed out after ${shown} without returning.`)
    this.name = 'ToolTimeoutError'
  }
}

/**
 * Races `work` against a deadline and an optional abort signal, and always
 * clears the timer/listener so a fast tool does not leak a pending timeout.
 */
function raceWithDeadline<T>(
  work: Promise<T>,
  ms: number,
  name: string,
  signal?: AbortSignal
): Promise<T> {
  if (ms <= 0 && !signal) return work

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const settle = (finish: () => void): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      finish()
    }
    const onAbort = (): void => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      settle(() => reject(error))
    }
    const timer =
      ms > 0
        ? setTimeout(() => settle(() => reject(new ToolTimeoutError(name, ms))), ms)
        : undefined

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    work.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error))
    )
  })
}

export function defineTool(
  name: string,
  description: string,
  parameters: JsonSchema,
  execute: (args: Record<string, unknown>) => Promise<ToolResult | string>,
  options: { timeoutMs?: number } = {}
): AgentTool {
  return {
    definition: { type: 'function', function: { name, description, parameters } },
    timeoutMs: options.timeoutMs,
    execute: async (args) => {
      const result = await execute(args)
      return typeof result === 'string' ? { content: result } : result
    }
  }
}

export function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = []
): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false }
}
