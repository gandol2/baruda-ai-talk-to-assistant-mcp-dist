/**
 * Codex CLI session identity for the ai-talk channel core.
 *
 * Measured on Codex CLI 0.147.0: an MCP server gets the session's work folder as cwd, no CODEX_*
 * environment variables and no roots capability; the thread id arrives only with tool calls
 * (`_meta.threadId`). So the server adopts it on the first call, before any address is built.
 * The thread name is not sent at all; it is read from $CODEX_HOME/session_index.jsonl
 * ({id, thread_name, updated_at}) — an internal Codex file, so a missing or changed file just
 * means "no name". The bridge gets it from thread/start and thread/name/updated instead.
 */

import { randomBytes } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { SessionIdentity } from '../../../core/src/index.ts'

export function sanitizeProject(dir: string): string {
  return (
    basename(dir)
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_-]/gu, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

/**
 * 8 characters of the thread id. The LAST ones: Codex ids are time-ordered UUIDv7, so the first 8
 * are the same for every thread started within about a minute.
 */
export function shortIdOf(value: string): string {
  const cleaned = value.replace(/^thr_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!cleaned) return randomBytes(4).toString('hex')
  return cleaned.slice(-8).padStart(8, '0')
}

/** Latest name Codex recorded for a thread, or ''. */
export function readThreadName(codexHome: string, threadId: string): string {
  try {
    const lines = readFileSync(join(codexHome, 'session_index.jsonl'), 'utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes(threadId)) continue
      try {
        const row = JSON.parse(lines[i]) as { id?: unknown; thread_name?: unknown }
        if (row.id === threadId && typeof row.thread_name === 'string') return row.thread_name.slice(0, 120)
      } catch {}
    }
  } catch {}
  return ''
}

/**
 * Work folder of a thread, from the first line of its rollout file (sessions/YYYY/MM/DD/rollout-*-<id>.jsonl,
 * an internal Codex file). '' when it is not found.
 */
export function readThreadFolder(codexHome: string, threadId: string): string {
  // The id is a UUIDv7: it carries the time, the folders carry the local date.
  const created = parseInt(threadId.replace(/-/g, '').slice(0, 12), 16)
  if (!/^[0-9a-f-]{36}$/i.test(threadId) || !(created > 0)) return ''
  for (const shift of [0, -1, 1]) {
    const day = new Date(created + shift * 86_400_000)
    if (Number.isNaN(day.getTime())) return ''
    const dir = join(codexHome, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'))
    try {
      const file = readdirSync(dir).find(name => name.endsWith(`${threadId}.jsonl`))
      if (!file) continue
      const cwd = (JSON.parse(firstLine(join(dir, file))) as { payload?: { cwd?: unknown } }).payload?.cwd
      return typeof cwd === 'string' ? cwd : ''
    } catch {}
  }
  return ''
}

function firstLine(file: string): string {
  const fd = openSync(file, 'r')
  try {
    const parts: Buffer[] = []
    for (;;) {
      const chunk = Buffer.alloc(64 * 1024)
      const size = readSync(fd, chunk, 0, chunk.length, null)
      const end = chunk.subarray(0, size).indexOf(10)
      parts.push(chunk.subarray(0, end < 0 ? size : end))
      if (end >= 0 || !size) return Buffer.concat(parts).toString('utf8')
    }
  } finally {
    closeSync(fd)
  }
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
  private readonly codexHome: string

  constructor(options: CodexSessionOptions = {}) {
    const env = options.env ?? process.env
    this.project = options.project ?? (env.AI_TALK_PROJECT || sanitizeProject(options.cwd ?? process.cwd()))
    const id = options.sessionId ?? env.AI_TALK_SESSION_ID ?? ''
    this.threadIdValue = id || null
    this.shortId = id ? shortIdOf(id) : randomBytes(4).toString('hex')
    this.sessionName = String(options.name ?? env.AI_TALK_SESSION_NAME ?? '').slice(0, 120)
    this.codexHome = env.CODEX_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.codex')
  }

  id(): string {
    return this.shortId
  }

  name(): string {
    if (this.sessionName || !this.threadIdValue) return this.sessionName
    return readThreadName(this.codexHome, this.threadIdValue)
  }

  /** The full Codex thread id, when known (used for thread/resume). */
  get threadId(): string | null {
    return this.threadIdValue
  }

  setName(name: string): void {
    this.sessionName = String(name ?? '').slice(0, 120)
  }

  /** Called with the thread id from a tool call's _meta, or from thread/start / thread/resume. */
  adoptThread(threadId: string): void {
    if (!threadId) return
    this.threadIdValue = threadId
    this.shortId = shortIdOf(threadId)
  }
}
