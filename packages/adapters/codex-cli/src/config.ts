/**
 * Codex CLI configuration helpers.
 *
 * Verified 2026-12-28 via Context7 (openai/codex codex-rs/config/src/mcp_types.rs):
 *   [mcp_servers.<name>] stdio keys: command, args, env (table), env_vars, cwd,
 *   enabled, required, enabled_tools, startup_timeout_sec.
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

/** Snippet the user appends to ~/.codex/config.toml to load the ai-talk MCP polling wrapper. */
export function codexMcpConfigSnippet(adapterDir: string, bunCommand = 'bun'): string {
  return [
    '# ai-talk — remote assistant channel (append to ~/.codex/config.toml)',
    '[mcp_servers.ai-talk]',
    `command = ${tomlString(bunCommand)}`,
    `args = ["run", "--cwd", ${tomlString(adapterDir)}, "--shell=bun", "--silent", "start"]`,
    'startup_timeout_sec = 30',
  ].join('\n')
}
