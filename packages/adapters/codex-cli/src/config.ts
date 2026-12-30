/**
 * Codex CLI configuration helpers.
 *
 * Verified 2026-12-31 via Context7 (openai/codex codex-rs/config/src/mcp_types.rs):
 *   [mcp_servers.<name>] over stdio: command, args, env (table), env_vars (names to hand on),
 *   startup_timeout_sec, tool_timeout_sec, tools.<tool>.approval_mode (auto | prompt | writes | approve). Unknown keys are refused.
 *   Config lives in $CODEX_HOME/config.toml (default ~/.codex/config.toml).
 */

import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { relayCommand } from '../../relay.ts'

/** TOML basic-string escaping for paths (Windows backslashes). */
export function tomlString(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

function defaultCodexHome(env: NodeJS.ProcessEnv): string {
  return join(env.HOME || env.USERPROFILE || homedir(), '.codex')
}

export function codexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CODEX_HOME || defaultCodexHome(env), 'config.toml')
}

/** Tools pre-approved by the snippet. channel_on is deliberately absent: opening is the user's decision. */
export const CODEX_APPROVED_TOOLS = ['channel_status', 'next_message', 'reply', 'channel_off'] as const

/** channel_on may wait up to 120 s for the public address. */
export const CODEX_TOOL_TIMEOUT_SEC = 180

/** Codex hands on only a few variables by itself. Both the relay and the daemon it starts read these. */
const HANDED_ON = [
  'AI_TALK_LANG', 'AI_TALK_LOCAL', 'AI_TALK_PORT', 'AI_TALK_MAX_WAIT', 'AI_TALK_IDLE_MINUTES', 'AI_TALK_TUNNEL_TOKEN', 'AI_TALK_PUBLIC_URL', 'AI_TALK_CODEX_BINARY',
  'AI_TALK_UPDATE_CHECK', 'AI_TALK_AUTO_UPDATE', 'AI_TALK_CLOUDFLARED_BINARY', 'AI_TALK_CLOUDFLARED_AUTO_INSTALL', 'AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED', 'CLOUDFLARED_PATH',
]

export interface CodexEntry {
  command: string
  args: string[]
  /** Only what differs from the defaults. */
  env: Record<string, string>
}

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

/** What this PC's entry has to contain. */
export function codexEntry(env: NodeJS.ProcessEnv = process.env): CodexEntry {
  const own: Record<string, string> = {}
  for (const name of ['AI_TALK_HOME', 'AI_TALK_CONTROL_PORT']) if (env[name]) own[name] = env[name]
  // The daemon does not share Codex's environment, so it is told where this Codex keeps its files. It travels as an HTTP header: ASCII only.
  if (env.CODEX_HOME && resolve(env.CODEX_HOME) !== resolve(defaultCodexHome(env))) own.AI_TALK_CODEX_HOME = encodeURIComponent(resolve(env.CODEX_HOME))
  return { ...relayCommand('codex', APP, { env }), env: own }
}

/** The ai-talk part of ~/.codex/config.toml. */
export function codexMcpConfigSnippet(entry: CodexEntry): string {
  const own = Object.entries(entry.env)
  return [
    '# ai-talk — remote assistant channel (append to ~/.codex/config.toml)',
    '[mcp_servers.ai-talk]',
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(', ')}]`,
    ...(own.length ? [`env = { ${own.map(([name, value]) => `${name} = ${tomlString(value)}`).join(', ')} }`] : []),
    `env_vars = [${HANDED_ON.map(tomlString).join(', ')}]`,
    'startup_timeout_sec = 30',
    `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}`,
    '',
    '# channel_on asks you every time; the other ai-talk tools run without asking.',
    '[mcp_servers.ai-talk.tools.channel_on]',
    'approval_mode = "prompt"',
    ...CODEX_APPROVED_TOOLS.flatMap(tool => [`[mcp_servers.ai-talk.tools.${tool}]`, 'approval_mode = "approve"']),
  ].join('\n')
}
