/**
 * What the user reads when a chat is opened for an assistant. The reader is not a developer:
 * no "tunnel", "token", "MCP" or "local mode" here (dist #28).
 */

import { renameHint } from './channel.ts'
import type { OpenChannelResult } from './channel.ts'

type Opened = Extract<OpenChannelResult, { ok: true }>
type Failed = Extract<OpenChannelResult, { ok: false }>

const minutes = (seconds: number, lang: 'ko' | 'en'): string => {
  const whole = Math.floor(seconds / 60)
  if (lang === 'ko') return seconds < 60 ? `${seconds}초` : seconds % 60 ? `${whole}분 ${seconds % 60}초` : `${whole}분`
  return seconds < 60 ? `${seconds} seconds` : seconds % 60 ? `${whole} min ${seconds % 60} s` : `${whole} minute${whole === 1 ? '' : 's'}`
}

/** `update`: a line from updateLine(), when there is a newer version. */
export function openedText(opened: Opened, lang: 'ko' | 'en', update = ''): string {
  const rename = renameHint(opened.session.agent, lang)
  const lines =
    lang === 'ko'
      ? [
          '비서를 연결할 준비가 됐습니다. 아래 상자 안의 글을 복사해서 비서에게 보내 주세요.',
          '',
          '```',
          opened.invite,
          '```',
          '',
          `- ${minutes(opened.seconds, lang)} 안에 보내 주세요. 시간이 지났으면 "비서 연결해 줘"라고 다시 말하면 됩니다.`,
          `- ${rename}`,
          '- 이 채팅방을 닫으면 연결도 끊깁니다. 지금 끊으려면 "비서 연결 끊어 줘"라고 말하세요.',
          ...(opened.local ? ['- 지금은 이 컴퓨터 안에 있는 비서만 연결할 수 있습니다.'] : []),
          ...(opened.warning ? ['- 이미 연결된 비서가 있습니다. 새 비서가 연결되면 이전 연결은 끊깁니다.'] : []),
        ]
      : [
          'Ready to connect your assistant. Copy the text in the box and send it to your assistant.',
          '',
          '```',
          opened.invite,
          '```',
          '',
          `- Send it within ${minutes(opened.seconds, lang)}. If time runs out, just say "connect my assistant" again.`,
          `- ${rename}`,
          '- Closing this chat also ends the connection. To end it now, say "disconnect my assistant".',
          ...(opened.local ? ['- Only an assistant on this computer can connect right now.'] : []),
          ...(opened.warning ? ['- An assistant is already connected. It will be disconnected when the new one connects.'] : []),
        ]
  if (update) lines.push(`- ${update}`)
  return lines.join('\n')
}

/** Plain explanation. The technical detail stays in the tool result for the agent. */
export function openFailedText(failed: Failed, lang: 'ko' | 'en'): string {
  const busy = /\b429\b|1015|too many/i.test(`${failed.error}\n${failed.detail}`)
  if (failed.stage === 'mode') {
    return lang === 'ko'
      ? '이미 다른 방식으로 연결이 열려 있습니다. "비서 연결 끊어 줘"라고 말한 다음 다시 연결해 주세요.'
      : 'A connection of another kind is already open. Say "disconnect my assistant" first, then connect again.'
  }
  if (lang === 'ko') {
    return busy
      ? '지금은 연결 서비스가 붐벼서 비서를 연결하지 못했습니다. 잠시 뒤에 "비서 연결해 줘"라고 다시 말해 주세요.'
      : '비서를 연결하지 못했습니다. 인터넷 연결을 확인한 다음 "비서 연결해 줘"라고 다시 말해 주세요.'
  }
  return busy
    ? 'The connection service is busy, so the assistant could not be connected. Please say "connect my assistant" again a little later.'
    : 'The assistant could not be connected. Check your internet connection, then say "connect my assistant" again.'
}
