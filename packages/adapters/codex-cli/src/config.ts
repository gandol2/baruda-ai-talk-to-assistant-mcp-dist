/**
 * Codex CLI configuration helpers.
 *
 * Verified 2026-12-28 via Context7 (openai/codex codex-rs/config/src/mcp_types.rs):
 *   [mcp_servers.<name>] stdio keys: command, args, env (table), env_vars, cwd,
 *   enabled, required, enabled_tools, startup_timeout_sec, tool_timeout_sec,
 *   default_tools_approval_mode, tools.<tool>.approval_mode (auto | prompt | writes | approve).
 *   Config lives in $CODEX_HOME/config.toml (default ~/.codex/config.toml).
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

/** TOML basic-string escaping for paths (Windows backslashes). */
export function tomlString(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

export function codexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.CODEX_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.codex')
  return join(home, 'config.toml')
}

/** Absolute path of the adapter dir inside an installed bundle (<AI_TALK_HOME>/app/packages/adapters/codex-cli). */
export function defaultCodexAdapterDir(appDir: string): string {
  return join(appDir, 'packages', 'adapters', 'codex-cli')
}

/**
 * Codex passes only a small fixed set of environment variables to stdio MCP servers (measured on
 * 0.147.0), so every variable the adapter reads has to be listed in env_vars. Unset ones are ignored.
 */
export const CODEX_FORWARDED_ENV = [
  'AI_TALK_LOCAL',
  'AI_TALK_LANG',
  'AI_TALK_PORT',
  'AI_TALK_MAX_WAIT',
  'AI_TALK_HOME',
  'AI_TALK_UPDATE_CHECK',
  'AI_TALK_AUTO_UPDATE',
  'AI_TALK_PROJECT',
  'AI_TALK_SESSION_NAME',
  'AI_TALK_CLOUDFLARED_BINARY',
  'CLOUDFLARED_PATH',
  'AI_TALK_TUNNEL_TOKEN',
  'AI_TALK_PUBLIC_URL',
  'AI_TALK_CODEX_BINARY',
  'CODEX_HOME',
] as const

/** Tools pre-approved by the snippet. channel_on is deliberately absent: opening is the user's decision. */
export const CODEX_APPROVED_TOOLS = ['channel_status', 'next_message', 'reply', 'channel_off'] as const

/** channel_on may wait up to 120 s for the public address. */
export const CODEX_TOOL_TIMEOUT_SEC = 180

/**
 * Snippet the user appends to ~/.codex/config.toml to load the ai-talk MCP polling wrapper.
 * No `cwd` key and no `bun run --cwd`: the server must keep the session's work folder as cwd.
 */
export function codexMcpConfigSnippet(adapterDir: string, bunCommand = 'bun'): string {
  const dir = adapterDir.replace(/[\\/]+$/, '')
  const args = ['--no-env-file', `--config=${dir}/bunfig.toml`, `${dir}/src/launch.ts`]
  return [
    '# ai-talk — remote assistant channel (append to ~/.codex/config.toml)',
    '[mcp_servers.ai-talk]',
    `command = ${tomlString(bunCommand)}`,
    `args = [${args.map(tomlString).join(', ')}]`,
    `env_vars = [${CODEX_FORWARDED_ENV.map(tomlString).join(', ')}]`,
    'startup_timeout_sec = 30',
    `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}`,
    '',
    '# channel_on asks you every time; the other ai-talk tools run without asking.',
    '[mcp_servers.ai-talk.tools.channel_on]',
    'approval_mode = "prompt"',
    ...CODEX_APPROVED_TOOLS.flatMap(tool => [`[mcp_servers.ai-talk.tools.${tool}]`, 'approval_mode = "approve"']),
  ].join('\n')
}
