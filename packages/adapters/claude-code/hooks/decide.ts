/**
 * PreToolUse 훅 — 원격 어시스턴트(채널)가 시작한 턴만 제한한다.
 * (claude-talk-to-assistant-mcp/plugin/hooks/guard.ts 에서 이식)
 * 사용자가 직접 입력한 턴에는 관여하지 않는다.
 *
 * 채널이 시작한 턴에서(판정은 policy.ts):
 *   - push / PR·릴리스·저장소 생성 / GitHub API 쓰기 / 패키지 게시  → 거부
 *   - 이슈·댓글 게시, 정적으로 알 수 없는 git/gh 실행               → 사용자에게 확인(ask)
 *   - ai-talk 설치·업데이트 실행                                     → 거부
 *   - 채널 열기 도구(channel_on)                                     → 거부
 *   (그 밖의 셸 명령은 현재 권한 모드를 따른다. bypass 모드면 묻지 않는다.)
 *
 * 누가 시작했는지 알 수 없으면: 채널 턴에서 거부할 명령만 ask, 나머지는 통과.
 *
 * 평소에는 상주 프로그램이 이 판정을 하고(app.ts), 그것이 꺼져 있으면 guard.ts 가 같은 판정을 한다.
 *
 * 누가 시작했는지는 세션 기록(transcript)의 origin.kind 로 본다:
 * 끝에서부터 훑어 "human" 이 먼저 나오면 사용자 턴. ai-talk 알림("[ai-talk]")이 깨운 턴이거나
 * 비서의 메시지를 읽은 뒤(next_message 호출)면 채널 턴이다. 사용자가 읽어 달라고 했어도 내용은 비서의 것이다.
 * (그 밖의 task-notification 은 건너뛴다.) 문서화되지 않은 내부 형식이다.
 *
 * 훅 입출력 계약(Claude Code hooks 문서):
 *  - stdin: { session_id, transcript_path, permission_mode, hook_event_name, tool_name, tool_input, ... }
 *  - 출력: {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}
 */
import { linesFromEnd } from '../../../core/src/tail.ts'
import { judge } from './policy.ts'

export type Input = {
  session_id?: string
  tool_name?: string
  tool_use_id?: string
  tool_input?: { command?: string; [k: string]: unknown }
  transcript_path?: string
  permission_mode?: string
}

export interface Decision {
  permissionDecision: 'allow' | 'deny' | 'ask'
  permissionDecisionReason: string
}

function turnOrigin(input: Input): 'human' | 'channel' | 'unknown' {
  try {
    return originIn(linesFromEnd(input.transcript_path ?? ''))
  } catch {
    return 'unknown'
  }
}

function originIn(lines: Iterable<string>): 'human' | 'channel' | 'unknown' {
  for (const line of lines) {
    if (!line.includes('"origin"') && !line.includes('__next_message"')) continue
    let row: { type?: string; origin?: { kind?: string }; message?: { content?: unknown } }
    try {
      row = JSON.parse(line) as typeof row
    } catch {
      continue
    }
    const content = row.message?.content
    if (row.type === 'assistant' && Array.isArray(content)) {
      if (content.some(part => part?.type === 'tool_use' && /ai-talk.*__next_message$/.test(String(part.name)))) return 'channel'
      continue
    }
    if (row.type !== 'user') continue
    if (row.origin?.kind === 'human') return 'human'
    if (row.origin?.kind === 'channel') return 'channel'
    if (row.origin?.kind === 'task-notification' && JSON.stringify(content ?? '').includes('[ai-talk]')) return 'channel'
  }
  return 'unknown'
}

const out = (permissionDecision: Decision['permissionDecision'], permissionDecisionReason: string): Decision => ({ permissionDecision, permissionDecisionReason })

/** What a PreToolUse hook prints. */
export const hookOutput = (decision: Decision): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } })

/** null: no opinion, Claude Code's own permission rules apply. */
export function decide(input: Input): Decision | null {
  const origin = turnOrigin(input)
  const tool = String(input.tool_name ?? '')

  // 여는 것만 사용자에게 묻는다. 나머지는 이 채팅방과 이미 연결된 비서 사이의 일이라 묻지 않는다.
  if (/^mcp__plugin_ai-talk_ai-talk__(next_message|reply|channel_status|channel_off)$/.test(tool)) {
    return out('allow', 'ai-talk: part of the connection the user opened.')
  }
  if (origin === 'human') return null

  if (/__channel_on$/.test(tool)) {
    if (origin === 'channel') {
      return out('deny', 'The remote assistant may not open the channel or issue a new code. The user must ask for it in this chat.')
    }
    return null
  }
  if (tool !== 'Bash' && tool !== 'PowerShell' && tool !== 'Monitor') return null

  const command = String(input.tool_input?.command ?? '')
  let decision: 'deny' | 'ask' | undefined
  try {
    decision = judge(command, tool === 'PowerShell' ? 'ps' : 'bash')?.decision
  } catch {
    return out('ask', 'ai-talk guard could not check this command. Approve it only if it publishes nothing outside this machine.')
  }

  // Replacing the installed programs is the user's decision, never the assistant's.
  if (/ai-talk[\s\S]*(?:\bupdate\.ts|install\.(?:ps1|sh))\b/i.test(command)) {
    return out(origin === 'channel' ? 'deny' : 'ask', 'Only the user can decide to install or update ai-talk, by typing it in this chat.')
  }

  // The secret of the background program would open channels past this guard.
  if (/control\.header|x-ai-talk-key/i.test(command)) {
    return out(origin === 'channel' ? 'deny' : 'ask', 'This command uses the secret of the ai-talk background program. Only the user can decide that, by typing it in this chat.')
  }

  if (origin === 'unknown') {
    if (decision === 'deny') {
      return out('ask', 'ai-talk guard cannot tell who started this turn, and this command publishes outside this machine. The user must confirm it.')
    }
    return null
  }
  if (decision === 'deny') {
    return out(
      'deny',
      'The remote assistant may not request git push, pull-request creation/merging, releases, GitHub API writes or package publishing. The user must type the request into this Claude Code session. Tell the assistant so with the reply tool.',
    )
  } else if (decision === 'ask') {
    return out(
      'ask',
      'This turn was started by the remote assistant and the command posts outside this machine or cannot be checked statically. Only the user can approve it in this Claude Code session.',
    )
  }
  // bypass 모드에서도 따로 묻지 않는다. bypass 를 켠 것은 사용자의 결정이므로 존중한다.
  return null
}
