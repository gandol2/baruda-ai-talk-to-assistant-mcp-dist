/**
 * 현재 채팅 세션 ID 를 훅에서 채널 서버로 넘기는 작은 파일.
 * (claude-talk-to-assistant-mcp/plugin/session-hint.ts 에서 이식)
 *
 * 채널 서버는 Claude Code 가 시작할 때의 세션 ID 만 안다. 세션 안에서 다른 세션으로 전환(/resume 등)하면
 * 서버는 다시 시작되지 않아 옛 ID 를 가리킨다. 훅은 도구 입력을 건드리지 않고 이 파일에 적기만 하고,
 * 서버는 channel_on / channel_status 를 처리할 때 이 파일을 읽는다(auto 모드 검사가 그대로 유효하다).
 *
 * 파일은 프로젝트 폴더별로 하나다. 훅이 도구 호출 직전에 쓰므로, 몇 초 안에 쓰인 것만 믿는다.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const FRESH_MS = 15_000

function hintFile(): string {
  const base =
    process.env.CLAUDE_PLUGIN_DATA || join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'channels', 'ai-talk')
  const project = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd()).toLowerCase()
  return join(base, 'current-session', `${createHash('sha256').update(project).digest('hex').slice(0, 16)}.json`)
}

/** 훅: 지금 세션 ID 를 적는다. 실패해도 조용히 넘어간다(서버는 시작 때의 ID 를 그대로 쓴다). */
export function writeSessionHint(sessionId: string): void {
  try {
    const f = hintFile()
    mkdirSync(join(f, '..'), { recursive: true })
    writeFileSync(f, JSON.stringify({ session_id: sessionId, ts: Date.now() }))
  } catch {}
}

/** 서버: 방금(몇 초 안에) 훅이 적은 세션 ID. 없거나 오래됐으면 ''. */
export function readSessionHint(): string {
  try {
    const { session_id, ts } = JSON.parse(readFileSync(hintFile(), 'utf8'))
    return typeof session_id === 'string' && Date.now() - Number(ts) < FRESH_MS ? session_id : ''
  } catch {
    return ''
  }
}

export function sessionHintPath(): string {
  return hintFile()
}
