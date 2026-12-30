/**
 * Identity of one Claude Code chat for the ai-talk channel core. The id, the project folder and the transcript
 * come from the plugin's hooks. The chat name is the last `custom-title` row in the transcript (undocumented
 * format; an unreadable name simply falls back to the project folder name).
 */

import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { linesFromEnd } from '../../core/src/index.ts'
import type { SessionIdentity } from '../../core/src/index.ts'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 표시용 프로젝트 이름(주소·세션 정보에 쓰는 슬러그). */
export function projectSlug(dir: string): string {
  return (
    basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '') || 'session'
  )
}

export class ClaudeCodeSession implements SessionIdentity {
  readonly agent = 'claude-code'
  readonly project: string
  readonly fullId: string
  private readonly transcript: string
  private title = ''
  private autoTitle = ''
  private scanned = 0

  constructor(options: { sessionId: string; projectDir: string; transcript: string }) {
    this.fullId = options.sessionId.toLowerCase()
    this.project = projectSlug(options.projectDir)
    this.transcript = options.transcript
  }

  /** 8자리 세션 ID. 주소 끝 경로에 들어간다. */
  id(): string {
    return this.fullId.slice(0, 8)
  }

  /**
   * 사용자가 붙인 이름(--name, /rename)이 먼저, 없으면 화면에 보이는 자동 제목(ai-title).
   * 이름은 바뀔 수 있어 부를 때마다 다시 보되, 기록 파일은 새로 늘어난 부분만 읽는다.
   */
  name(): string {
    try {
      const size = statSync(this.transcript).size
      // 겹쳐 읽는 만큼: 지난번에 쓰다 만 줄이 있었을 수 있다.
      const from = size < this.scanned ? 0 : Math.max(0, this.scanned - 4096)
      let auto = ''
      for (const line of size === this.scanned ? [] : linesFromEnd(this.transcript, from)) {
        const isAuto = !auto && line.includes('"ai-title"')
        if (!isAuto && !line.includes('"custom-title"')) continue
        try {
          const row = JSON.parse(line) as { type?: string; customTitle?: unknown; aiTitle?: unknown }
          if (row.type === 'custom-title' && typeof row.customTitle === 'string') {
            this.title = row.customTitle.slice(0, 120)
            break
          }
          if (isAuto && row.type === 'ai-title' && typeof row.aiTitle === 'string') auto = row.aiTitle.slice(0, 120)
        } catch {}
      }
      if (auto) this.autoTitle = auto
      this.scanned = size
    } catch {}
    return this.title || this.autoTitle
  }
}
