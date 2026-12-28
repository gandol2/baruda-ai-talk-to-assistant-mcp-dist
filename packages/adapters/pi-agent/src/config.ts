/**
 * Pi Agent configuration helpers.
 *
 * Verified 2026-12-28 via Context7 (earendil-works/pi packages/coding-agent/docs/mcp.md, cli.md):
 *   - built-in MCP servers live in mcp.json at the Pi agent directory (~/.pi/agent/mcp.json) or
 *     .pi/mcp.json for the current project (--local), shape: { "mcpServers": { "<name>": {
 *     "command", "args", "env", "cwd" } } }
 *   - `pi mcp add <server> [--local] -- <command> [args...]` adds a stdio server.
 *   - `timeout` is the per-request limit in seconds (default 60; `pi mcp add` has no option for it).
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

export function piMcpConfigPath(options: { local?: boolean; cwd?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const env = options.env ?? process.env
  if (options.local) return join(options.cwd ?? process.cwd(), '.pi', 'mcp.json')
  const home = env.HOME || env.USERPROFILE || homedir()
  return join(home, '.pi', 'agent', 'mcp.json')
}

/** Absolute path of the adapter dir inside an installed bundle (<AI_TALK_HOME>/app/packages/adapters/pi-agent). */
export function defaultPiAdapterDir(appDir: string): string {
  return join(appDir, 'packages', 'adapters', 'pi-agent')
}

/** channel_on waits up to 120 s for the public address to answer. */
export const PI_MCP_TIMEOUT_SECONDS = 180

export function piMcpServerEntry(adapterDir: string, bunCommand = 'bun'): { command: string; args: string[]; timeout: number } {
  return { command: bunCommand, args: ['run', '--cwd', adapterDir, '--shell=bun', '--silent', 'start'], timeout: PI_MCP_TIMEOUT_SECONDS }
}

/** mcp.json document the user merges into ~/.pi/agent/mcp.json (or adds with `pi mcp add`). */
export function piMcpConfigSnippet(adapterDir: string, bunCommand = 'bun'): string {
  return JSON.stringify({ mcpServers: { 'ai-talk': piMcpServerEntry(adapterDir, bunCommand) } }, null, 2)
}
