#!/usr/bin/env bun
/**
 * Connects the installed app to one coding agent:  bun <app>/packages/adapters/register.ts <auto|claude|codex|pi>
 * "auto" finds the agent this command was started from, so nobody has to pick a name.
 * The installers run it when AI_TALK_AGENT is set, so that one command does everything (dist #23).
 * Safe to run again. Prints, in plain words, the one thing the user does next.
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexConfigPath } from './codex-cli/src/config.ts'
import { hasAiTalk } from './codex-cli/src/setup.ts'
import { gitFolder, relayCommand } from './relay.ts'

export type Agent = 'claude' | 'codex' | 'pi'
/** Runs a command to its end. */
export type Run = (command: string, args: string[], env?: NodeJS.ProcessEnv) => { ok: boolean; output: string }

const PLUGIN = 'ai-talk@ai-talk-local'

/** Find an executable without a shell; npm installs on Windows only provide .cmd files. */
export function findCommand(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const names = platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const candidate of names) if (existsSync(join(dir, candidate))) return join(dir, candidate)
  }
  return null
}

const run: Run = (command, args, env = process.env) => {
  const file = findCommand(command) ?? command
  // .cmd files need cmd.exe. The arguments are our own constants and the install path, quoted.
  const viaCmd = /\.cmd$/i.test(file)
  const result = viaCmd
    ? spawnSync(`"${file}" ${args.map(a => `"${a}"`).join(' ')}`, { shell: true, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    : spawnSync(file, args, { env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`.trim() }
}

interface ProcessRow {
  pid: number
  parent: number
  commandLine: string
}

/** Which agent does this process belong to, judged by its command line? */
export function agentOf(commandLine: string): Agent | null {
  // Only the program and its script count, not the text the agent passed to a shell.
  const words = (commandLine.match(/"[^"]*"|\S+/g) ?? []).slice(0, 3).map(w => w.replace(/"/g, '').replaceAll('\\', '/').toLowerCase())
  const program = (words[0] ?? '').split('/').pop()?.replace(/\.exe$/, '') ?? ''
  if (program === 'claude' || program === 'codex' || program === 'pi') return program
  if (program !== 'node' && program !== 'bun') return null
  for (const word of words.slice(1)) {
    if (/\/claude-code\/|\/bin\/claude$/.test(word)) return 'claude'
    if (/\/@openai\/codex\/|\/bin\/codex$/.test(word)) return 'codex'
    if (/\/pi-coding-agent\/|\/bin\/pi$/.test(word)) return 'pi'
  }
  return null
}

/** The nearest agent among the processes that started `pid`; environment marks are the fallback. */
export function detectAgent(rows: ProcessRow[], pid: number, env: NodeJS.ProcessEnv = {}): Agent | null {
  const byPid = new Map(rows.map(row => [row.pid, row]))
  const seen = new Set<number>()
  for (let at = byPid.get(pid); at && !seen.has(at.pid); at = byPid.get(at.parent)) {
    seen.add(at.pid)
    const agent = agentOf(at.commandLine)
    if (agent) return agent
  }
  if (Object.keys(env).some(name => name.startsWith('CODEX_') && name !== 'CODEX_HOME')) return 'codex'
  if (env.CLAUDECODE) return 'claude'
  return null
}

function listProcesses(): ProcessRow[] {
  const [command, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }"]]
      : ['ps', ['-axo', 'pid=,ppid=,args=']]
  const out = spawnSync(command as string, args as string[], { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 32 << 20 }).stdout ?? ''
  return out.split(/\r?\n/).flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), commandLine: m[3] }] : []
  })
}

export interface RegisterOptions {
  run?: Run
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** The Bun that runs this file. */
  bun?: string
}

/**
 * The tunnel settings the user saved, or nothing. The chat that runs this may have started before they were
 * saved, or may hide tokens from its commands, and the background program must not lose them.
 */
export function savedTunnel(options: RegisterOptions = {}): NodeJS.ProcessEnv {
  const { run: exec = run, platform = process.platform, env = process.env } = options
  const names = 'AI_TALK_TUNNEL_TOKEN|AI_TALK_PUBLIC_URL'
  let text = ''
  let line: RegExp
  if (platform === 'win32') {
    text = exec('reg.exe', ['query', 'HKCU\\Environment']).output
    line = new RegExp(`^\\s*(${names})\\s+REG_(?:EXPAND_)?SZ\\s+(\\S+)\\s*$`, 'gm')
  } else {
    // The lines written by scripts/set-named-tunnel.sh, in the file it picks for this shell.
    const home = env.HOME || homedir()
    const zshrc = join(env.ZDOTDIR || home, '.zshrc')
    const others = ['.bashrc', '.bash_profile', '.profile'].map(name => join(home, name))
    const files = basename(env.SHELL || '') === 'zsh' ? [zshrc, ...others] : [...others, zshrc]
    for (const file of [...(env.AI_TALK_PROFILE ? [env.AI_TALK_PROFILE] : []), ...files]) {
      const saved = existsSync(file) ? /^# >>> ai-talk named tunnel >>>$([\s\S]*?)^# <<< ai-talk named tunnel <<<$/m.exec(readFileSync(file, 'utf8')) : null
      if (saved) {
        text = saved[1]
        break
      }
    }
    line = new RegExp(`^export (${names})='([^']+)'$`, 'gm')
  }
  const found = Object.fromEntries([...text.matchAll(line)].map(m => [m[1], m[2]]))
  // Half a pair would be reported as a wrong setting.
  return found.AI_TALK_TUNNEL_TOKEN && found.AI_TALK_PUBLIC_URL ? found : {}
}

/**
 * Connects one agent, refreshes the others that are already connected (their files were replaced too), and
 * has the background program take over the new files. Returns the refreshed agents and sentences for the user.
 */
export function register(agent: Agent, appDir: string, options: RegisterOptions = {}): { refreshed: Agent[]; notes: string[] } {
  const { run: exec = run, platform = process.platform, env = process.env, bun = process.execPath } = options
  const must = (command: string, args: string[], withEnv?: NodeJS.ProcessEnv): void => {
    const result = exec(command, args, withEnv)
    if (!result.ok) throw new Error(`${command} ${args.join(' ')} failed:\n${result.output.slice(-600)}`)
  }
  const app = appDir.replaceAll('\\', '/')
  const notes: string[] = []

  const prepareClaude = (): void => {
    const plugin = join(appDir, 'packages', 'adapters', 'claude-code')
    const hooks = join(plugin, 'hooks')
    // The normal hooks need sh and curl from Git Bash.
    if (platform === 'win32' && !gitFolder(env)) copyFileSync(join(hooks, 'hooks.bun.json'), join(hooks, 'hooks.json'))
    // As delivered it runs mcp.ts, which works everywhere but keeps a Bun process per chat.
    writeFileSync(join(plugin, '.mcp.json'), `${JSON.stringify({ mcpServers: { 'ai-talk': relayCommand('claude', app, { env, platform, bun }) } }, null, 2)}\n`)
  }
  const connectCodex = (): void => must(bun, [`${app}/packages/adapters/codex-cli/src/setup.ts`])

  if (agent === 'claude') {
    prepareClaude()
    // An entry left by an earlier install may point to another folder.
    if (!exec('claude', ['plugin', 'marketplace', 'add', app]).ok) {
      exec('claude', ['plugin', 'marketplace', 'remove', 'ai-talk-local'])
      must('claude', ['plugin', 'marketplace', 'add', app])
    }
    must('claude', ['plugin', 'install', PLUGIN, '--scope', 'user'])
    exec('claude', ['plugin', 'update', PLUGIN])
  } else if (agent === 'codex') {
    connectCodex()
  } else {
    must('pi', ['install', `${app}/packages/adapters/pi-agent`])
    // The earlier way (an MCP entry) would offer the same tools twice.
    exec('pi', ['mcp', 'remove', 'ai-talk'])
  }

  // Pi reads its files from the app folder, so there is nothing to refresh for it.
  const refreshed: Agent[] = []
  const refresh = (other: Agent, connected: () => boolean, action: () => void): void => {
    if (other === agent) return
    try {
      if (!connected()) return
      action()
      refreshed.push(other)
    } catch (err) {
      notes.push(`ai-talk could not be updated in ${other}. Run this command again there. (${err instanceof Error ? err.message : err})`)
    }
  }
  refresh(
    'claude',
    () => exec('claude', ['plugin', 'list']).output.includes(PLUGIN),
    () => {
      prepareClaude()
      must('claude', ['plugin', 'marketplace', 'update', 'ai-talk-local'])
      must('claude', ['plugin', 'update', PLUGIN])
    },
  )
  refresh(
    'codex',
    () => {
      const file = codexConfigPath(env)
      return existsSync(file) && hasAiTalk(readFileSync(file, 'utf8'))
    },
    connectCodex,
  )

  // Last, so that it runs the new files. --refresh waits until no chat is connected.
  must(bun, [`${app}/packages/daemon/src/start.ts`, '--refresh'], { ...env, ...savedTunnel({ run: exec, platform, env }) })
  return { refreshed, notes }
}

/** What the agent should tell the user, word for word. */
export function nextStep(agent: Agent, newWindow: boolean, refreshed: Agent[] = []): string {
  const also = {
    claude: ['열려 있는 Claude Code 채팅에서는 /reload-plugins 를 입력해 주세요.', 'In open Claude Code chats, type /reload-plugins.'],
    codex: ['열려 있는 Codex는 종료하고 다시 켜 주세요.', 'Close Codex and open it again.'],
    pi: ['', ''],
  }
  const more = (lang: 0 | 1): string => refreshed.map(name => ` ${also[name][lang]}`).join('')
  const steps = {
    claude: ['채팅창에 /reload-plugins 를 입력한 다음 "비서 연결해 줘"라고 말해 주세요.', 'Type /reload-plugins in the chat, then say "connect my assistant".'],
    codex: ['Codex를 종료하고 다시 켠 다음 "비서 연결해 줘"라고 말해 주세요.', 'Close Codex, open it again, then say "connect my assistant".'],
    pi: ['채팅창에 /reload 를 입력한 다음 "비서 연결해 줘"라고 말해 주세요.', 'Type /reload in the chat, then say "connect my assistant".'],
  }[agent]
  if (!newWindow) return `준비가 끝났습니다. ${steps[0]}${more(0)}\nReady. ${steps[1]}${more(1)}`
  return `준비가 끝났습니다. 지금 이 창을 닫고 새 창에서 다시 시작한 다음 "비서 연결해 줘"라고 말해 주세요.${more(0)}\nReady. Close this window, start again in a new window, then say "connect my assistant".${more(1)}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const asked = String(process.argv[2] ?? '').toLowerCase()
  const agent = (asked === 'auto' ? (detectAgent(listProcesses(), process.pid, process.env) ?? '') : asked).replace(/^claude-code$/, 'claude').replace(/^codex-cli$/, 'codex').replace(/^pi-agent$/, 'pi') as Agent
  if (!['claude', 'codex', 'pi'].includes(agent)) {
    console.error(asked === 'auto' ? 'ai-talk: could not tell which agent this is. Run the same command again with AI_TALK_AGENT set to claude, codex or pi.' : 'usage: register.ts <auto|claude|codex|pi>')
    process.exit(2)
  }
  try {
    const { refreshed, notes } = register(agent, resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'))
    console.log(`ai-talk: ready in ${[agent, ...refreshed].join(', ')}`)
    for (const note of notes) console.log(note)
    console.log(`\nTELL THE USER (in their language, nothing else):\n${nextStep(agent, process.env.AI_TALK_NEW_WINDOW === '1', refreshed)}`)
  } catch (err) {
    console.error(`ai-talk: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
}
