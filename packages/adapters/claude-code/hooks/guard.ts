#!/usr/bin/env bun
/**
 * PreToolUse 훅 — 원격 어시스턴트(채널)가 시작한 턴만 제한한다.
 * (claude-talk-to-assistant-mcp/plugin/hooks/guard.ts 에서 이식)
 * 사용자가 직접 입력한 턴에는 관여하지 않는다.
 *
 * 채널이 시작한 턴에서:
 *   - push / PR 생성·병합            → 거부
 *   - 채널 열기 도구(channel_on)     → 거부
 *   (그 밖의 셸 명령은 현재 권한 모드를 따른다. bypass 모드면 묻지 않는다.)
 *
 * 그리고 턴과 무관하게:
 *   - channel_on / channel_status 호출 직전에 지금 세션 ID 를 파일에 적는다(session-hint.ts).
 *     채널 서버는 클로드 코드가 시작할 때의 세션 ID 만 알고, 세션 안에서 다른 세션으로 전환하면
 *     옛 ID 를 계속 가리키기 때문이다. 도구 입력과 승인 여부는 건드리지 않는다(auto 모드 검사가 그대로 유효).
 *
 * 누가 시작했는지는 세션 기록(transcript)의 origin.kind 로 본다:
 * 끝에서부터 훑어 "human" 이 먼저 나오면 사용자 턴, "channel" 이 먼저 나오면 채널 턴.
 * (task-notification 같은 다른 종류는 건너뛴다.) 문서화되지 않은 내부 형식이다.
 *
 * 훅 입출력 계약(Claude Code hooks 문서):
 *  - stdin: { session_id, transcript_path, permission_mode, hook_event_name, tool_name, tool_input, ... }
 *  - 출력: {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}
 */
import { readFileSync } from 'node:fs'
import { writeSessionHint } from '../session-hint.ts'

type Input = {
  session_id?: string
  tool_name?: string
  tool_input?: { command?: string; [k: string]: unknown }
  transcript_path?: string
  permission_mode?: string
}

async function readStdin(): Promise<string> {
  const bun = (globalThis as { Bun?: { stdin: { text(): Promise<string> } } }).Bun
  if (bun) return await bun.stdin.text()
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array | string))
  return Buffer.concat(chunks).toString('utf8')
}

let input: Input = {}
try {
  input = JSON.parse(await readStdin()) as Input
} catch {
  process.exit(0)
}

function turnOrigin(): 'human' | 'channel' | 'unknown' {
  let lines: string[]
  try {
    lines = readFileSync(input.transcript_path ?? '', 'utf8').split('\n')
  } catch {
    return 'unknown'
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"origin"')) continue
    let row: { type?: string; origin?: { kind?: string } }
    try {
      row = JSON.parse(lines[i]) as { type?: string; origin?: { kind?: string } }
    } catch {
      continue
    }
    if (row.type !== 'user') continue
    if (row.origin?.kind === 'human') return 'human'
    if (row.origin?.kind === 'channel') return 'channel'
  }
  return 'unknown'
}

const origin = turnOrigin()
const toolName = input.tool_name ?? ''

// 사용자 턴의 channel_on / channel_status: 현재 세션 ID 를 파일에 적어 서버가 읽게 한다.
// 도구 입력은 바꾸지 않는다(바꾸면 auto 모드가 호출을 검사하지 못해 /ai-talk:on 이 막힌다). 결정도 내리지 않는다.
if (origin !== 'channel' && /__channel_(on|status)$/.test(toolName) && input.session_id) {
  writeSessionHint(input.session_id)
  process.exit(0)
}
if (origin !== 'channel') process.exit(0)

const out = (permissionDecision: 'deny' | 'ask', permissionDecisionReason: string): never => {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } }))
  process.exit(0)
}

const tool = input.tool_name ?? ''
if (/__channel_on$/.test(tool)) {
  out('deny', 'The remote assistant may not open the channel or issue a new code. The user must run /ai-talk:on in this session.')
}
if (tool !== 'Bash' && tool !== 'PowerShell') process.exit(0)

const command = String(input.tool_input?.command ?? '')
const PUSH = [
  /\bgit\b[^|;&\n]*\bpush\b/i,
  /\bgh\s+pr\s+(create|merge)\b/i,
  /\bgh\s+(release\s+create|repo\s+(create|sync))\b/i,
]
if (PUSH.some(re => re.test(command))) {
  out(
    'deny',
    'The remote assistant may not request git push or pull-request creation/merging. The user must type the request into this Claude Code session. Tell the assistant so with the reply tool.',
  )
}

// bypass 모드에서도 따로 묻지 않는다. bypass 를 켠 것은 사용자의 결정이므로 존중한다.
// 채널 턴에서 막는 것은 위의 push·PR·채널 열기뿐이다.
process.exit(0)
