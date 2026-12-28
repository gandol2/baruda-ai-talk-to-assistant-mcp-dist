/**
 * Pi Agent session identity for the ai-talk channel core.
 *
 * Pi RPC `get_state` returns (verified 2026-12-28 via Context7: earendil-works/pi
 * packages/coding-agent/docs/rpc-commands.md):
 *   { sessionId, sessionName?, sessionFile, model?, thinkingLevel, isStreaming, isCompacting, … }
 * `sessionName` is the display name set with `set_session_name` (omitted when unset) and
 * `sessionId` identifies the session. The channel shows the first 8 alphanumerics of sessionId.
 */

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import type { SessionIdentity } from '../../../core/src/index.ts'

export function sanitizePiProject(dir: string): string {
  return (
    basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

export function piShortId(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!cleaned) return randomBytes(4).toString('hex')
  return cleaned.slice(0, 8).padEnd(8, '0')
}

export interface PiSessionOptions {
  env?: NodeJS.ProcessEnv
  cwd?: string
  sessionId?: string
  project?: string
  name?: string
}

export class PiSession implements SessionIdentity {
  readonly agent = 'pi-agent'
  readonly project: string

  private sessionIdValue: string | null
  private shortId: string
  private sessionName: string

  constructor(options: PiSessionOptions = {}) {
    const env = options.env ?? process.env
    this.project = options.project ?? (env.AI_TALK_PROJECT || sanitizePiProject(options.cwd ?? process.cwd()))
    const id = options.sessionId ?? env.AI_TALK_SESSION_ID ?? env.PI_SESSION_ID ?? ''
    this.sessionIdValue = id || null
    this.shortId = id ? piShortId(id) : randomBytes(4).toString('hex')
    this.sessionName = String(options.name ?? env.AI_TALK_SESSION_NAME ?? env.PI_SESSION_NAME ?? '').slice(0, 120)
  }

  id(): string {
    return this.shortId
  }

  name(): string {
    return this.sessionName
  }

  get sessionId(): string | null {
    return this.sessionIdValue
  }

  setName(name: string): void {
    this.sessionName = String(name ?? '').slice(0, 120)
  }

  adoptSessionId(sessionId: string): void {
    if (!sessionId) return
    this.sessionIdValue = sessionId
    this.shortId = piShortId(sessionId)
  }

  /** Apply a Pi `get_state` response payload ({ sessionId, sessionName }). */
  applyState(state: unknown): void {
    if (!state || typeof state !== 'object') return
    const s = state as { sessionId?: unknown; sessionName?: unknown }
    if (typeof s.sessionId === 'string' && s.sessionId) this.adoptSessionId(s.sessionId)
    if (typeof s.sessionName === 'string' && s.sessionName) this.setName(s.sessionName)
  }
}
