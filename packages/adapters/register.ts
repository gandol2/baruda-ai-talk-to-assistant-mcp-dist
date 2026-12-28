#!/usr/bin/env bun
/**
 * Connects the installed app to one coding agent:  bun <app>/packages/adapters/register.ts <claude|codex|pi>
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
  const agent = String(process.argv[2] ?? '').toLowerCase().replace(/^claude-code$/, 'claude').replace(/^codex-cli$/, 'codex').replace(/^pi-agent$/, 'pi') as Agent
  if (!['claude', 'codex', 'pi'].includes(agent)) {
    console.error('usage: register.ts <claude|codex|pi>')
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
