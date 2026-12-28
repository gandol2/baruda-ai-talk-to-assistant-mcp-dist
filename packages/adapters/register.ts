#!/usr/bin/env bun
/**
 * Connects the installed app to one coding agent:  bun <app>/packages/adapters/register.ts <auto|claude|codex|pi>
 * "auto" finds the agent this command was started from, so nobody has to pick a name.
 * The installers run it when AI_TALK_AGENT is set, so that one command does everything (dist #23).
 * Safe to run again. Prints, in plain words, the one thing the user does next.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Agent = 'claude' | 'codex' | 'pi'
export type Run = (command: string, args: string[]) => { ok: boolean; output: string }

const PLUGIN = 'ai-talk@ai-talk-local'

/** Find an executable without a shell; npm installs on Windows only provide .cmd files. */
export function findCommand(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const names = platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const candidate of names) if (existsSync(join(dir, candidate))) return join(dir, candidate)
  }
  return null
}

const run: Run = (command, args) => {
  const file = findCommand(command) ?? command
  // .cmd files need cmd.exe. The arguments are our own constants and the install path, quoted.
  const viaCmd = /\.cmd$/i.test(file)
  const result = viaCmd
    ? spawnSync(`"${file}" ${args.map(a => `"${a}"`).join(' ')}`, { shell: true, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    : spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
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

export function register(agent: Agent, appDir: string, exec: Run = run): void {
  const must = (command: string, args: string[]): void => {
    const result = exec(command, args)
    if (!result.ok) throw new Error(`${command} ${args.join(' ')} failed:\n${result.output.slice(-600)}`)
  }
  const app = appDir.replaceAll('\\', '/')
  if (agent === 'claude') {
    // An entry left by an earlier install may point to another folder.
    if (!exec('claude', ['plugin', 'marketplace', 'add', app]).ok) {
      exec('claude', ['plugin', 'marketplace', 'remove', 'ai-talk-local'])
      must('claude', ['plugin', 'marketplace', 'add', app])
    }
    must('claude', ['plugin', 'install', PLUGIN, '--scope', 'user'])
    exec('claude', ['plugin', 'update', PLUGIN])
  } else if (agent === 'codex') {
    must(process.execPath, [`${app}/packages/adapters/codex-cli/src/setup.ts`])
  } else {
    must('pi', ['install', `${app}/packages/adapters/pi-agent`])
    // The earlier way (an MCP entry) would offer the same tools twice.
    exec('pi', ['mcp', 'remove', 'ai-talk'])
  }
}

/** What the agent should tell the user, word for word. */
export function nextStep(agent: Agent, newWindow: boolean): string {
  const steps = {
    claude: ['채팅창에 /reload-plugins 를 입력한 다음 "비서 연결해 줘"라고 말해 주세요.', 'Type /reload-plugins in the chat, then say "connect my assistant".'],
    codex: ['Codex를 종료하고 다시 켠 다음 "비서 연결해 줘"라고 말해 주세요.', 'Close Codex, open it again, then say "connect my assistant".'],
    pi: ['채팅창에 /reload 를 입력한 다음 "비서 연결해 줘"라고 말해 주세요.', 'Type /reload in the chat, then say "connect my assistant".'],
  }[agent]
  if (!newWindow) return `준비가 끝났습니다. ${steps[0]}\nReady. ${steps[1]}`
  return '준비가 끝났습니다. 지금 이 창을 닫고 새 창에서 다시 시작한 다음 "비서 연결해 줘"라고 말해 주세요.\nReady. Close this window, start again in a new window, then say "connect my assistant".'
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const asked = String(process.argv[2] ?? '').toLowerCase()
  const agent = (asked === 'auto' ? (detectAgent(listProcesses(), process.pid, process.env) ?? '') : asked).replace(/^claude-code$/, 'claude').replace(/^codex-cli$/, 'codex').replace(/^pi-agent$/, 'pi') as Agent
  if (!['claude', 'codex', 'pi'].includes(agent)) {
    console.error(asked === 'auto' ? 'ai-talk: could not tell which agent this is. Run the same command again with AI_TALK_AGENT set to claude, codex or pi.' : 'usage: register.ts <auto|claude|codex|pi>')
    process.exit(2)
  }
  try {
    register(agent, resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'))
    console.log(`ai-talk: ready in ${agent}`)
    console.log(`\nTELL THE USER (in their language, nothing else):\n${nextStep(agent, process.env.AI_TALK_NEW_WINDOW === '1')}`)
  } catch (err) {
    console.error(`ai-talk: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
}
