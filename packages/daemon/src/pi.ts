/** Channels of Pi sessions. The Pi extension drives them over the control port and reads events by long poll. */

import { AgentChannel } from './agent-channel.ts'
import type { Shared } from './agent-channel.ts'
import type { ChannelStatus, OpenChannelResult, SessionIdentity } from '../../core/src/index.ts'
import { piShortId } from '../../adapters/pi-agent/src/session.ts'

type PiEvent = { n: number } & ({ type: 'message'; id: string; text: string } | { type: 'connected' | 'reset' | 'closed' })

interface PiChat {
  link: AgentChannel
  name: string
  events: PiEvent[]
  last: number
  wake: (() => void) | null
}

/** The extension still has to read `closed`. */
const KEEP_CLOSED_MS = 60_000

export class PiApp {
  private readonly shared: Shared
  private readonly chats = new Map<string, PiChat>()

  constructor(shared: Shared) {
    this.shared = shared
  }

  get links(): AgentChannel[] {
    return [...this.chats.values()].map(chat => chat.link)
  }

  /** undefined: there is no such session (or no such request). */
  async handle(action: string, query: URLSearchParams, body: Record<string, unknown>, gone: AbortSignal): Promise<unknown> {
    const id = String(body.id ?? query.get('id') ?? '')
    if (!id) return undefined
    if (action === 'POST open') return this.open(id, body)
    const chat = this.chats.get(id)
    if (action === 'POST close') {
      await chat?.link.close(body.reason === 'session_ended' ? 'session_ended' : 'user_closed')
      if (!chat?.link.active && this.chats.get(id) === chat) this.chats.delete(id)
      return {}
    }
    if (!chat) return undefined
    switch (action) {
      case 'GET events':
        return this.events(chat, Number(query.get('after')) || 0, Math.min(50, Math.max(0, Number(query.get('wait')) || 0)) * 1000, gone)
      case 'GET status':
        return chat.link.channel.status() satisfies ChannelStatus
      case 'POST reply':
        return { seq: chat.link.reply(String(body.text ?? ''), body.reply_to ? String(body.reply_to) : undefined) }
      case 'POST ask':
        chat.link.channel.emitApprovalNeeded({ tool_name: String(body.tool_name ?? '').slice(0, 120), description: String(body.description ?? '') })
        return {}
      case 'POST name':
        chat.name = String(body.name ?? '').slice(0, 120)
        return {}
      default:
        return undefined
    }
  }

  private async open(id: string, body: Record<string, unknown>): Promise<OpenChannelResult> {
    let chat = this.chats.get(id)
    if (!chat?.link.active) {
      chat = this.create(id, body)
      this.chats.set(id, chat)
    }
    chat.name = String(body.name ?? '').slice(0, 120)
    const opened = await chat.link.open({ seconds: typeof body.seconds === 'number' ? body.seconds : undefined, local: body.local === true, pid: Number(body.pid) || null })
    if (!opened.ok && !chat.link.active && this.chats.get(id) === chat) this.chats.delete(id)
    return opened
  }

  private create(id: string, body: Record<string, unknown>): PiChat {
    const session: SessionIdentity = {
      agent: 'pi-agent',
      project: String(body.project ?? '') || 'session',
      id: () => piShortId(id),
      name: () => chat.name,
    }
    const add = (event: PiEvent): void => {
      chat.events.push(event)
      chat.wake?.()
    }
    const chat: PiChat = {
      name: '',
      events: [],
      last: 0,
      wake: null,
      link: new AgentChannel({
        shared: this.shared,
        session,
        lang: body.lang === 'ko' || body.lang === 'en' ? body.lang : undefined,
        onMessage: () => {
          const next = chat.link.inbox.take()
          if (!next) return
          add({ n: ++chat.last, type: 'message', id: next.meta.message_id, text: next.content })
        },
        onConnected: () => add({ n: ++chat.last, type: 'connected' }),
        onReset: () => {
          // Nothing of the old connection may still be delivered.
          chat.events = []
          add({ n: ++chat.last, type: 'reset' })
        },
        onClosed: by => {
          if (by === 'assistant') add({ n: ++chat.last, type: 'closed' })
          setTimeout(() => {
            if (!chat.link.active && this.chats.get(id) === chat) this.chats.delete(id)
          }, KEEP_CLOSED_MS).unref?.()
        },
      }),
    }
    return chat
  }

  private async events(chat: PiChat, after: number, waitMs: number, gone: AbortSignal): Promise<{ events: PiEvent[]; last: number }> {
    // Read ones are dropped. A higher number than ours comes from an earlier channel of the same session.
    if (after <= chat.last) chat.events = chat.events.filter(e => e.n > after)
    if (!chat.events.length) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => end(), waitMs)
        const end = (): void => {
          clearTimeout(timer)
          if (chat.wake === end) chat.wake = null
          resolve()
        }
        chat.wake?.()
        chat.wake = end
        gone.addEventListener('abort', end, { once: true })
      })
    }
    return { events: [...chat.events], last: chat.last }
  }
}
