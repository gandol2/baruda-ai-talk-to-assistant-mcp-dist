import type { IncomingHttpHeaders } from 'node:http'

export interface ToolResult {
  text: string
  isError?: boolean
  /** Called when the caller hung up or cancelled before the result was sent. */
  undelivered?: () => void
}

export interface ToolContext {
  meta: Record<string, unknown>
  headers: IncomingHttpHeaders
  /** Process id of the relay the agent started for this chat; 0 when it did not say. */
  child: number
  /** Aborted when the caller hung up or cancelled the call. */
  gone: AbortSignal
}

/** The MCP tools one kind of agent sees. */
export interface AgentTools {
  version: string
  instructions(): Promise<string>
  tools: readonly Record<string, unknown>[]
  call(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>
}
