/**
 * Pi Agent session identity for the ai-talk channel core.
 *
 * Pi RPC `get_state` returns (verified 2026-12-28 via Context7: earendil-works/pi
 * packages/coding-agent/docs/rpc-commands.md):
 *   { sessionId, sessionName?, sessionFile, model?, thinkingLevel, isStreaming, isCompacting, … }
 * `sessionName` is the display name set with `set_session_name` (omitted when unset) and
 * `sessionId` identifies the session. The channel shows the LAST 8 alphanumerics of sessionId:
 * it is a time-ordered UUID, so sessions started close together share the leading digits.
 *
 * As an MCP server Pi (measured on 1.12.0) passes no session id or name; it only answers
 * `roots/list` with the session working folder. So the MCP adapter takes the project name from
 * roots and uses a random id. PI_SESSION_ID is deliberately not read: Pi sets it for its shell
 * tool only, so a value seen here belongs to an outer Pi that launched this one.
 */

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionIdentity } from '../../../core/src/index.ts'

export function sanitizePiProject(dir: string): string {
  return (
    basename(dir)
      .toLowerCase()
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}_-]/gu, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

export function piShortId(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!cleaned) return randomBytes(4).toString('hex')
  return cleaned.slice(-8).padStart(8, '0')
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

  private projectValue: string
  private readonly explicitProject: boolean
  private sessionIdValue: string | null
  private shortId: string
  private sessionName: string

  constructor(options: PiSessionOptions = {}) {
    const env = options.env ?? process.env
    const explicit = options.project ?? env.AI_TALK_PROJECT
    this.explicitProject = !!explicit
    this.projectValue = explicit || sanitizePiProject(options.cwd ?? process.cwd())
    const id = options.sessionId ?? env.AI_TALK_SESSION_ID ?? ''
    this.sessionIdValue = id || null
    this.shortId = id ? piShortId(id) : randomBytes(4).toString('hex')
    this.sessionName = String(options.name ?? env.AI_TALK_SESSION_NAME ?? '').slice(0, 120)
  }

  get project(): string {
    return this.projectValue
  }

  /** Take the project name from MCP `roots/list` (the Pi session folder). An explicit project wins. */
  adoptRoots(roots: readonly { uri?: unknown }[]): void {
    if (this.explicitProject) return
    const uri = roots.find(r => typeof r?.uri === 'string' && r.uri.startsWith('file:'))?.uri
    if (typeof uri !== 'string') return
    try {
      this.projectValue = sanitizePiProject(fileURLToPath(uri))
    } catch {}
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
