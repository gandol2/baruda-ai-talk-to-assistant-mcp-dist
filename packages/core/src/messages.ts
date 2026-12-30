/**
 * What the user reads when a chat is opened for an assistant. The reader is not a developer:
 * no "tunnel", "token", "MCP" or "local mode" here (dist #28).
 */

import { renameHint } from './channel.ts'
import type { OpenChannelResult } from './channel.ts'
import type { TunnelProgressStage } from './ready.ts'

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

function stageWord(stage: TunnelProgressStage | undefined, lang: 'ko' | 'en'): string {
  const words: Record<TunnelProgressStage, { ko: string; en: string }> = {
    starting: { ko: '터널 시작', en: 'starting the tunnel' },
    dns: { ko: 'DNS 주소 확인', en: 'DNS lookup' },
    http: { ko: '공개 주소 응답 확인', en: 'checking the public address' },
    ready: { ko: '마무리', en: 'finishing' },
  }
  return (words[stage ?? 'starting'] ?? words.starting)[lang]
}

/** Plain explanation. The technical detail stays in the tool result for the agent. */
export function openFailedText(failed: Failed, lang: 'ko' | 'en'): string {
  // Fall back to text sniffing when a caller built the failure without `cause`. A 429 is always "busy".
  const busy = failed.cause === 'busy' || /\b429\b|1015|too many/i.test(`${failed.error}\n${failed.detail}`)
  const cause = busy ? 'busy' : (failed.cause ?? 'other')
  if (failed.stage === 'mode') {
    return lang === 'ko'
      ? '이미 다른 방식으로 연결이 열려 있습니다. "비서 연결 끊어 줘"라고 말한 다음 다시 연결해 주세요.'
      : 'A connection of another kind is already open. Say "disconnect my assistant" first, then connect again.'
  }
  const stage = failed.verifyStage
  if (lang === 'ko') {
    switch (cause) {
      case 'busy':
        return '클라우드플레어 연결 서비스가 붐비고 있습니다(요청 한도 429). 인터넷 문제가 아니니 잠시 뒤에 "비서 연결해 줘"라고 다시 말해 주세요.'
      case 'dns_nxdomain':
        return '클라우드플레어 쪽 주소 등록이 지연되고 있습니다(NXDOMAIN). 인터넷 문제가 아닙니다. 바로 다시 시도하지 말고 잠시 뒤에 "비서 연결해 줘"라고 말해 주세요. 계속 이러면 Named Tunnel 사용을 권합니다.'
      case 'dns_doh':
        return '공용 DNS(DoH)에 닿지 못해 주소를 확인하지 못했습니다. 네트워크에서 DNS(HTTPS)가 막혀 있을 수 있으니 다른 네트워크나 Named Tunnel 을 써 보세요.'
      case 'named_probe':
        return 'Named Tunnel 주소가 이 채팅에 닿지 못했습니다. AI_TALK_PUBLIC_URL, 터널 토큰, Cloudflare Public Hostname 의 포트(기본 43100)와 로컬 포트가 맞는지 확인해 주세요. 다른 PC 에서 같은 터널 토큰을 쓰고 있어도 이렇게 됩니다(PC 마다 토큰과 주소가 따로 필요합니다).'
      case 'timeout':
        return `연결이 ${stageWord(stage, 'ko')} 단계에서 정해진 시간 안에 끝나지 않았습니다. 잠시 뒤에 다시 "비서 연결해 줘"라고 말해 주세요.`
      case 'tunnel_exit':
        return 'cloudflared 가 실행되지 않았거나 도중에 꺼졌습니다. 잠시 뒤에 다시 "비서 연결해 줘"라고 말해 주세요.'
      case 'config':
        return 'Named Tunnel 설정이 잘못되었습니다. AI_TALK_TUNNEL_TOKEN 과 AI_TALK_PUBLIC_URL 을 둘 다 올바르게 넣거나, 둘 다 지워서 기본 연결로 돌아가 주세요.'
      case 'port_in_use': {
        const port = failed.portInUse?.port
        const name = (failed.portInUse?.sessionName ?? '').trim()
        if (port !== undefined && name) {
          return `다른 활성 세션(${name})이 로컬 포트 ${port}번을 사용 중입니다. 기존 세션에서 "비서 연결 끊어 줘"라고 하거나 그 창을 닫은 뒤 다시 시도해 주세요.`
        }
        if (port !== undefined) {
          return `로컬 포트 ${port}번이 이미 사용 중입니다. 이전 ai-talk 프로세스나 다른 프로그램이 포트를 잡고 있을 수 있습니다.`
        }
        return '로컬 포트가 이미 사용 중입니다. 이전 ai-talk 프로세스나 다른 프로그램이 포트를 잡고 있을 수 있습니다.'
      }
      case 'cancelled':
        return '비서 연결을 열지 못했습니다. 다시 "비서 연결해 줘"라고 말해 주세요.'
      default:
        return '비서를 연결하지 못했습니다. 잠시 뒤에 "비서 연결해 줘"라고 다시 말해 주세요.'
    }
  }
  switch (cause) {
    case 'busy':
      return 'Cloudflare\'s connection service is busy (rate limit 429). This is not your internet connection — please say "connect my assistant" again in a little while.'
    case 'dns_nxdomain':
      return 'Cloudflare is still publishing the address (NXDOMAIN), a Cloudflare-side delay — not your internet connection. Do not retry immediately; say "connect my assistant" again in a moment. If this keeps happening, a Named Tunnel is a better fit.'
    case 'dns_doh':
      return 'The public DNS (DoH) resolvers could not be reached to look up the address. DNS/HTTPS may be blocked on this network — try another network or a Named Tunnel.'
    case 'named_probe':
      return 'The Named Tunnel address did not reach this chat. Check AI_TALK_PUBLIC_URL, the tunnel token, and that the Cloudflare Public Hostname port (default 43100) matches the local port. The same tunnel token on another PC also causes this: each PC needs its own token and address.'
    case 'timeout':
      return `Connecting timed out at the ${stageWord(stage, 'en')} stage. Please say "connect my assistant" again in a moment.`
    case 'tunnel_exit':
      return 'cloudflared could not start or stopped unexpectedly. Please say "connect my assistant" again in a moment.'
    case 'config':
      return 'The Named Tunnel configuration is invalid. Set both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL correctly, or clear both to go back to the default connection.'
    case 'port_in_use': {
      const port = failed.portInUse?.port
      const name = (failed.portInUse?.sessionName ?? '').trim()
      if (port !== undefined && name) {
        return `Another active session (${name}) is using local port ${port}. Say "disconnect my assistant" in that session or close its window, then try again.`
      }
      if (port !== undefined) {
        return `Local port ${port} is already in use. An earlier ai-talk process or another program may be holding the port.`
      }
      return 'The local port is already in use. An earlier ai-talk process or another program may be holding the port.'
    }
    case 'cancelled':
      return 'The assistant could not be connected. Please say "connect my assistant" again.'
    default:
      return 'The assistant could not be connected. Please say "connect my assistant" again in a moment.'
  }
}
