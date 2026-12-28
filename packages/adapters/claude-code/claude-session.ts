/**
 * Claude Code session identity for the ai-talk channel core.
 *
 * Ported from claude-talk-to-assistant-mcp/plugin/server.ts:
 *  - session id comes from CLAUDE_CODE_SESSION_ID (first 8 chars; random when absent);
 *  - the user can /resume another session inside the same process — the plugin hook writes the
 *    current session id to the hint file (session-hint.ts) and refresh() adopts it, but only if
 *    it looks like a UUID and its transcript exists;
 *  - the chatroom name is the last `custom-title` row in the session transcript JSONL
 *    (undocumented format; an unreadable name simply falls back to the project folder name).
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { SessionIdentity } from '../../core/src/index.ts'
import { readSessionHint } from './session-hint.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 표시용 프로젝트 이름(주소·세션 정보에 쓰는 슬러그). */
export function projectSlug(dir?: string): string {
  const raw = basename(dir ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd())
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

export interface ClaudeCodeSessionOptions {
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
  /** 훅이 적은 세션 ID 를 읽는 함수(시험용 주입). 기본은 session-hint.ts 의 readSessionHint. */
  readHint?: () => string
}

export class ClaudeCodeSession implements SessionIdentity {
  readonly agent = 'claude-code'
  readonly project: string

  private readonly env: NodeJS.ProcessEnv
  private readonly logFn: (line: string) => void
  private readonly readHintFn: () => string
  private fullId: string
  private shortId: string

  constructor(options: ClaudeCodeSessionOptions = {}) {
    this.env = options.env ?? process.env
    this.project = projectSlug(this.env.CLAUDE_PROJECT_DIR)
    const envId = this.env.CLAUDE_CODE_SESSION_ID ?? ''
    this.fullId = UUID.test(envId) ? envId.toLowerCase() : ''
    this.shortId = this.fullId ? this.fullId.slice(0, 8) : randomBytes(4).toString('hex')
    this.logFn = options.log ?? (() => {})
    this.readHintFn = options.readHint ?? readSessionHint
  }

  /** 8자리 세션 ID. 주소 끝 경로에 들어간다. */
  id(): string {
    return this.shortId
  }

  /** 시작 때 환경 변수로 받은 실제 UUID (없으면 ''). */
  get fullSessionId(): string {
    return this.fullId
  }

  /** ID 가 Claude Code 에서 온 것이 아니라 이 서버가 만든 것인지. */
  get generated(): boolean {
    return !this.fullId
  }

  /** 그 세션의 기록 파일 경로(없으면 ''). 세션 이름을 읽고, 훅이 준 ID 가 실제 세션인지 확인하는 데 쓴다. */
  transcriptOf(id: string): string {
    try {
      const root = join(this.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')
      for (const dir of readdirSync(root)) {
        const f = join(root, dir, `${id}.jsonl`)
        if (existsSync(f)) return f
      }
    } catch {}
    return ''
  }

  /** 훅이 적어 둔 현재 세션 ID 를 받아들인다. 형식이 맞고 실제 세션 기록이 있을 때만. 바뀌었으면 true. */
  adoptSession(given: unknown): boolean {
    const id = String(given ?? '').toLowerCase()
    if (!UUID.test(id) || id === this.fullId || !this.transcriptOf(id)) return false
    this.logFn(`세션 ID 갱신: ${this.fullId || '(없음)'} → ${id}`)
    this.fullId = id
    this.shortId = id.slice(0, 8)
    return true
  }

  /** 채널을 열거나 상태를 볼 때 호출된다. 훅 파일에 새 세션 ID 가 있으면 받아들인다. */
  refresh(): boolean {
    return this.adoptSession(this.readHintFn())
  }

  /**
   * 채팅 세션의 이름(사용자가 --name 이나 /rename 으로 붙인 것). 세션 기록 파일의 마지막 custom-title 을 읽는다.
   * 이름은 바뀔 수 있어 필요할 때마다 다시 읽는다. 못 읽으면 빈 문자열.
   */
  name(): string {
    if (!this.fullId) return ''
    const f = this.transcriptOf(this.fullId)
    if (!f) return ''
    let lines: string[]
    try {
      lines = readFileSync(f, 'utf8').split('\n')
    } catch {
      return ''
    }
    // 사용자가 붙인 이름이 먼저, 없으면 화면에 보이는 자동 제목(ai-title).
    let auto = ''
    for (let i = lines.length - 1; i >= 0; i--) {
      const isAuto = !auto && lines[i].includes('"ai-title"')
      if (!isAuto && !lines[i].includes('"custom-title"')) continue
      try {
        const row = JSON.parse(lines[i]) as { type?: string; customTitle?: unknown; aiTitle?: unknown }
        if (row.type === 'custom-title' && typeof row.customTitle === 'string') return row.customTitle.slice(0, 120)
        if (isAuto && row.type === 'ai-title' && typeof row.aiTitle === 'string') auto = row.aiTitle.slice(0, 120)
      } catch {}
    }
    return auto
  }
}
