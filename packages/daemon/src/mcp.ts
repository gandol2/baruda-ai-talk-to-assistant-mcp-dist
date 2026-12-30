/**
 * MCP for Claude Code and Codex. Their chats start a small relay (adapters/mcp.sh), which answers the
 * handshake itself from files written here and passes on only tool calls and cancellations, one JSON-RPC
 * message per request. So a chat that never connects an assistant does not start the daemon.
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { runtimeFile } from '../../core/src/daemon-client.ts'
import type { AgentTools, ToolResult } from './types.ts'

/** The process id of the relay. */
const CHILD_HEADER = 'x-ai-talk-child'

interface Rpc {
  id?: string | number | null
  method?: unknown
  params?: Record<string, unknown>
}

const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

/** Calls under way, by relay and request id. */
const calls = new Map<string, AbortController>()

export async function serveCall(app: AgentTools, body: string, req: IncomingMessage, res: ServerResponse, gone: AbortSignal): Promise<void> {
  const { id, method, params: given } = JSON.parse(body) as Rpc
  const params = object(given)
  const child = Number(req.headers[CHILD_HEADER]) || 0
  if (method === 'notifications/cancelled') calls.get(`${child} ${JSON.stringify(params.requestId)}`)?.abort()
  if (method !== 'tools/call' || id === undefined || id === null) {
    res.writeHead(202)
    res.end()
    return
  }

  const key = `${child} ${JSON.stringify(id)}`
  const cancel = new AbortController()
  gone.addEventListener('abort', () => cancel.abort(), { once: true })
  calls.set(key, cancel)
  const name = String(params.name)
  let result: ToolResult
  try {
    result = await app.call(name, object(params.arguments), { meta: object(params._meta), headers: req.headers, child, gone: cancel.signal })
  } catch (err) {
    result = { text: `${name} failed: ${err instanceof Error ? err.message : err}`, isError: true }
  }
  if (calls.get(key) === cancel) calls.delete(key)
  if (cancel.signal.aborted) result.undelivered?.()
  if (res.destroyed) return
  if (!cancel.signal.aborted) {
    res.on('close', () => {
      if (!res.writableFinished) result.undelivered?.()
    })
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: result.text }], ...(result.isError ? { isError: true } : {}) } }))
}

/** What the relay answers by itself. One line each; `init` follows the protocol version the relay puts first. */
export async function writeRelayFiles(kind: string, app: AgentTools, env: NodeJS.ProcessEnv): Promise<void> {
  const init = { capabilities: { tools: {} }, serverInfo: { name: 'ai-talk', version: app.version }, instructions: await app.instructions() }
  for (const [name, text] of [['init', JSON.stringify(init).slice(1)], ['tools', JSON.stringify({ tools: app.tools })]]) {
    const file = runtimeFile(`mcp-${kind}.${name}`, env)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    // Chats may read it at this moment.
    writeFileSync(`${file}.${process.pid}`, `${text}\n`, { mode: 0o600 })
    renameSync(`${file}.${process.pid}`, file)
  }
}

export const hasRelayFiles = (kind: string, env: NodeJS.ProcessEnv): boolean => ['init', 'tools'].every(name => existsSync(runtimeFile(`mcp-${kind}.${name}`, env)))
