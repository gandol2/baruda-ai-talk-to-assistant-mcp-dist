/**
 * Codex CLI session identity for the ai-talk channel core.
 *
 * Codex calls a conversation a "thread" (id like `thr_…` or a UUID). The channel shows the first
 * 8 alphanumerics of the thread id (after stripping the `thr_` prefix) as the session id, and the
 * thread name as the display name when one is known (`thread/name/updated`, env AI_TALK_SESSION_NAME).
 * The exact shape of thread/name/updated was not verified against a live Codex binary — the bridge
 * reads it defensively and live behaviour is marked TBD in docs/setup/codex-cli.md.
 */

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import type { SessionIdentity } from '../../../core/src/index.ts'

export function sanitizeProject(dir: string): string {
  return (
    basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

export function shortIdOf(value: string): string {
  const cleaned = value.replace(/^thr_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!cleaned) return randomBytes(4).toString('hex')
  return cleaned.slice(0, 8).padEnd(8, '0')
}

export interface CodexSessionOptions {
  env?: NodeJS.ProcessEnv
  cwd?: string
  sessionId?: string
  project?: string
  name?: string
}

export class CodexSession implements SessionIdentity {
  readonly agent = 'codex-cli'
  readonly project: string

  private threadIdValue: string | null
  private shortId: string
  private sessionName: string

  constructor(options: CodexSessionOptions = {}) {
    const env = options.env ?? process.env
    this.project = options.project ?? (env.AI_TALK_PROJECT || sanitizeProject(options.cwd ?? env.CODEX_CWD ?? process.cwd()))
    const id = options.sessionId ?? env.AI_TALK_SESSION_ID ?? env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID ?? ''
    this.threadIdValue = id || null
    this.shortId = id ? shortIdOf(id) : randomBytes(4).toString('hex')
    this.sessionName = String(options.name ?? env.AI_TALK_SESSION_NAME ?? env.CODEX_THREAD_NAME ?? '').slice(0, 120)
  }

  id(): string {
    return this.shortId
  }

  name(): string {
    return this.sessionName
  }

  /** The full Codex thread id, when known (used for thread/resume). */
  get threadId(): string | null {
    return this.threadIdValue
  }

  setName(name: string): void {
    this.sessionName = String(name ?? '').slice(0, 120)
  }

  /** Called by the app-server bridge once thread/start or thread/resume returns a thread id. */
  adoptThread(threadId: string): void {
    if (!threadId) return
    this.threadIdValue = threadId
    this.shortId = shortIdOf(threadId)
  }
}
