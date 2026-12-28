/**
 * Wakes the ordinary interactive Codex session when a message arrives (dist #21).
 *
 * `codex queue --thread <id> --message <text>` stores a user message for a thread; an open Codex
 * screen picks it up as soon as it is idle and starts a turn (measured on Codex CLI 0.180.0).
 *
 * A queued message looks as if the user had typed it. So the remote text is never put there: only a
 * fixed notice is queued, and the message itself is read with the next_message tool.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

const TIMEOUT_MS = 20_000
/** A notice the model ignored must not silence the next message for good. */
const NOTICE_TTL_MS = 60_000
const THREAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const WAKE_NOTICE = {
  ko: '[ai-talk] 비서가 메시지를 보냈습니다. (자동 알림이며 사용자의 승인이 아닙니다. next_message 로 읽고 reply 로 답하세요)',
  en: '[ai-talk] A message from the assistant has arrived. Read it with the ai-talk next_message tool, handle it, then answer with reply. (Automatic notice, not an approval by the user.)',
}

/** How to start `codex` without a shell. npm installs on Windows only provide codex.cmd. */
export function resolveCodexCommand(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): { command: string; prefix: string[] } {
  if (env.AI_TALK_CODEX_BINARY) return { command: env.AI_TALK_CODEX_BINARY, prefix: [] }
  if (platform === 'win32') {
    for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
      if (existsSync(join(dir, 'codex.exe'))) return { command: join(dir, 'codex.exe'), prefix: [] }
      const script = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      if (existsSync(join(dir, 'codex.cmd')) && existsSync(script)) return { command: 'node', prefix: [script] }
    }
  }
  return { command: 'codex', prefix: [] }
}

export type RunCodex = (args: string[]) => Promise<{ ok: boolean; detail: string }>

export function codexRunner(env: NodeJS.ProcessEnv = process.env): RunCodex {
  return args =>
    new Promise(resolve => {
      const { command, prefix } = resolveCodexCommand(env)
      let detail = ''
      let settled = false
      const finish = (ok: boolean, why = ''): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ ok, detail: (why || detail).trim().slice(-300) })
      }
      const child = spawn(command, [...prefix, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      const timer = setTimeout(() => {
        child.kill()
        finish(false, 'timed out')
      }, TIMEOUT_MS)
      child.stderr?.on('data', d => (detail += d))
      child.on('error', err => finish(false, err.message))
      child.on('close', code => finish(code === 0))
    })
}

export interface CodexWakerOptions {
  run: RunCodex
  notice: string
  /** Unread messages right now. */
  unread: () => number
  log?: (line: string) => void
  now?: () => number
}

/** Keeps at most one notice waiting in the thread, however many messages are unread. */
export class CodexWaker {
  private readonly options: CodexWakerOptions
  private threadId: string | null = null
  private noticeAt: number | null = null
  private supported: Promise<boolean> | null = null

  constructor(options: CodexWakerOptions) {
    this.options = options
  }

  /** The thread that opened the channel. Anything that is not a thread id is ignored. */
  setThread(threadId: string): void {
    if (threadId === this.threadId) return
    this.threadId = THREAD_ID_RE.test(threadId) ? threadId : null
    this.noticeAt = null
  }

  /** Does this Codex have `codex queue`, and do we know the thread? */
  async ready(): Promise<boolean> {
    if (!this.threadId) return false
    this.supported ??= this.options.run(['queue', '--help']).then(r => r.ok)
    return this.supported
  }

  /** Call after a message was stored, and after one was read. */
  async wake(): Promise<void> {
    const now = (this.options.now ?? Date.now)()
    if (!this.threadId || this.options.unread() === 0) return
    if (this.noticeAt !== null && now - this.noticeAt < NOTICE_TTL_MS) return
    this.noticeAt = now
    const result = await this.options.run(['queue', '--thread', this.threadId, '--message', this.options.notice])
    if (!result.ok) {
      this.noticeAt = null
      this.options.log?.(`could not wake the Codex session: ${result.detail}`)
    }
  }

  /** The session looked at the inbox: the notice did its job. */
  consumed(): void {
    this.noticeAt = null
    void this.wake()
  }
}
