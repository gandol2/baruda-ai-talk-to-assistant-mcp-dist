/** Which command starts the relay (mcp.sh, or mcp.ts where there is no sh) for a chat of Claude Code or Codex. */

import { existsSync } from 'node:fs'
import { basename, delimiter, dirname, join } from 'node:path'

/**
 * The folder of Git for Windows, for its Bash. Claude Code runs hooks with it. Same places as Claude Code 2.1:
 * its own setting, the usual install folders, next to git on PATH. (bash.exe in System32 is WSL, which cannot run our hooks.)
 */
export function gitFolder(env: NodeJS.ProcessEnv = process.env): string | null {
  const set = env.CLAUDE_CODE_GIT_BASH_PATH
  if (set && existsSync(set)) {
    const root = dirname(dirname(set))
    return basename(root).toLowerCase() === 'usr' ? dirname(root) : root
  }
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')].flatMap(dir => (dir ? [join(dir, 'Git')] : []))
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    // <Git>/cmd/git.exe or <Git>/mingw64/bin/git.exe
    if (existsSync(join(dir, 'git.exe'))) roots.push(dirname(dir), dirname(dirname(dir)))
  }
  return roots.find(root => existsSync(join(root, 'bin', 'bash.exe'))) ?? null
}

export function relayCommand(kind: 'claude' | 'codex', appDir: string, options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; bun?: string } = {}): { command: string; args: string[] } {
  const { env = process.env, platform = process.platform, bun = process.execPath } = options
  const slashes = (path: string): string => (platform === 'win32' ? path.replaceAll('\\', '/') : path)
  const file = (name: string): string => `${slashes(appDir)}/packages/adapters/${name}`
  // On Windows not bin/sh.exe: that one only starts a second process.
  const git = platform === 'win32' ? gitFolder(env) : null
  const sh = platform === 'win32' ? git && join(git, 'usr', 'bin', 'sh.exe') : '/bin/sh'
  if (sh && (platform !== 'win32' || existsSync(sh))) return { command: slashes(sh), args: [file('mcp.sh'), kind, slashes(bun)] }
  return { command: slashes(bun), args: ['--smol', file('mcp.ts'), kind] }
}
