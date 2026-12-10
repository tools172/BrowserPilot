import type { JsonSchema, ToolDefinition } from '../../llm/types'

export interface ToolResult {
  content: string
  isError?: boolean
}

export interface AgentTool {
  definition: ToolDefinition
  execute(args: Record<string, unknown>): Promise<ToolResult>
}

/**
 * Registry of the tools exposed to the model.
 *
 * The agent core never knows which concrete tools exist: it asks for the JSON
 * schema list and dispatches by name, so a new tool only needs to be registered.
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

  async invoke(name: string, rawArguments: string): Promise<ToolResult> {
    const tool = this.tools.get(name)
    if (!tool) return { content: `Unknown tool "${name}".`, isError: true }

    let args: Record<string, unknown>
    try {
      args = rawArguments.trim() ? (JSON.parse(rawArguments) as Record<string, unknown>) : {}
    } catch {
      return { content: `Invalid JSON arguments for "${name}": ${rawArguments}`, isError: true }
    }

    try {
      return await tool.execute(args)
    } catch (error) {
      return { content: error instanceof Error ? error.message : String(error), isError: true }
    }
  }
}

export function defineTool(
  name: string,
  description: string,
  parameters: JsonSchema,
  execute: (args: Record<string, unknown>) => Promise<ToolResult | string>
): AgentTool {
  return {
    definition: { type: 'function', function: { name, description, parameters } },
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
