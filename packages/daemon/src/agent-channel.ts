/** The channel of one agent session inside the daemon: its messages, its local port and the life of its agent. */

import { Channel, MessageInbox } from '../../core/src/index.ts'
import type { ChannelGate, CloseReason, InboundMeta, OpenChannelResult, PortInUseFailure, SessionIdentity, SharedTunnel, TunnelVerifier } from '../../core/src/index.ts'

export interface InboundMessage {
  content: string
  meta: InboundMeta
}

/** What all sessions of the daemon share. */
export interface Shared {
  env: NodeJS.ProcessEnv
  lang: 'ko' | 'en'
  log: (line: string) => void
  tunnel: SharedTunnel
  /** Channels reachable through the tunnel. */
  publicGate: ChannelGate
  /** Channels for an assistant on this PC only: another port, which the tunnel does not know. */
  localGate: ChannelGate
  /** Test override. */
  verifyTunnel?: TunnelVerifier
  isAlive: (pid: number) => boolean
  /** The process that started this one, or null when unknown. */
  parentOf: (pid: number) => Promise<number | null>
}

export interface AgentChannelOptions {
  shared: Shared
  session: SessionIdentity
  lang?: 'ko' | 'en'
  silentNotice?: { afterMs: number; text: string }
  /** A message is waiting in `inbox`. */
  onMessage: () => void
  onConnected?: () => void
  /** The previous connection is gone; its unread messages were dropped. */
  onReset?: () => void
  /** Closed for any reason: the user, the assistant, or the agent went away. */
  onClosed: (by: 'session' | 'assistant') => void
}

const WATCH_MS = 1_000

export class AgentChannel {
  readonly channel: Channel
  readonly inbox = new MessageInbox<InboundMessage>()
  private readonly shared: Shared
  private gate: ChannelGate | null = null
  private joining: Promise<PortInUseFailure | null> = Promise.resolve(null)
  private watch: ReturnType<typeof setInterval> | null = null
  /** Set while we close it ourselves; otherwise a close comes from the assistant. */
  private ours = false
  /** Goes up with every close, so that an open still waiting for its port notices. */
  private closes = 0
  /** Calls of open() under way. */
  private opening = 0
  /** Messages of the present connection: an answer to an earlier assistant must not reach the new one. */
  private readonly received = new Set<string>()

  constructor(options: AgentChannelOptions) {
    const { shared } = options
    this.shared = shared
    this.channel = new Channel({
      session: options.session,
      tunnel: shared.tunnel.lease(),
      lang: options.lang ?? shared.lang,
      log: shared.log,
      maxWaitSeconds: Number(shared.env.AI_TALK_MAX_WAIT ?? 25),
      forceLocal: shared.env.AI_TALK_LOCAL === '1',
      silentNotice: options.silentNotice,
      verifyTunnel: shared.verifyTunnel,
      sink: {
        deliverMessage: (content, meta) => {
          this.received.add(meta.message_id)
          this.inbox.push({ content, meta })
          options.onMessage()
        },
        notifyStatus: event => {
          if (event === 'connected') options.onConnected?.()
        },
        onReset: () => {
          this.inbox.clear()
          this.received.clear()
          options.onReset?.()
        },
      },
      onClosed: async () => {
        const by = this.ours ? 'session' : 'assistant'
        this.unwatch()
        await this.leaveGate()
        options.onClosed(by)
      },
    })
  }

  /** Also true while open() has not answered yet, so that nobody forgets a channel that is about to open. */
  get active(): boolean {
    return this.opening > 0 || this.live
  }

  private get live(): boolean {
    return this.channel.isOpen || this.channel.status().opening
  }

  /** `pid`: the agent process. The channel ends when it is gone: a killed window tells nobody. */
  async open(options: { seconds?: number; local?: boolean; pid: number | null }): Promise<OpenChannelResult> {
    this.opening++
    try {
      return await this.openNow(options)
    } finally {
      this.opening--
    }
  }

  /** Gives back a message the agent never got. Not when its connection has ended meanwhile. */
  putBack(message: InboundMessage): void {
    if (this.received.has(message.meta.message_id)) this.inbox.putBack(message)
  }

  /** null when nobody is connected, or when `replyTo` is not a message of the present connection. */
  reply(text: string, replyTo?: string): number | null {
    return replyTo && !this.received.has(replyTo) ? null : this.channel.emitReply(text, replyTo)
  }

  private async openNow(options: { seconds?: number; local?: boolean; pid: number | null }): Promise<OpenChannelResult> {
    const { channel, shared } = this
    let { closes } = this
    await channel.settled()
    const local = options.local === true || shared.env.AI_TALK_LOCAL === '1'
    const gate = local ? shared.localGate : shared.publicGate
    // An open channel stays as it is; openChannel explains a request for the other kind.
    if (!channel.isOpen && this.gate !== gate) {
      // Still opening in the other mode: the newer request wins.
      if (this.gate) {
        await this.close('user_closed')
        closes++
      }
      this.gate = gate
      this.joining = gate.join(channel)
    }
    const busy = await this.joining
    if (busy) {
      if (this.gate === gate) this.gate = null
      return busy
    }
    if (closes !== this.closes) {
      if (!this.live) await this.leaveGate()
      return { ok: false, stage: 'tunnel', cause: 'cancelled', error: 'the channel was closed while it was opening', detail: '' }
    }
    this.watchProcess(options.pid)
    const opened = await channel.openChannel({ seconds: options.seconds, local })
    if (!opened.ok && !this.live) {
      this.unwatch()
      await this.leaveGate()
    }
    return opened
  }

  async close(reason: CloseReason): Promise<void> {
    this.closes++
    this.ours = true
    try {
      await this.channel.closeChannel(reason)
    } finally {
      this.ours = false
    }
  }

  private watchProcess(pid: number | null): void {
    this.unwatch()
    if (!pid) return
    this.watch = setInterval(() => {
      if (this.shared.isAlive(pid)) return
      this.shared.log(`agent process ${pid} is gone; closing its channel`)
      this.unwatch()
      void this.close('session_ended')
    }, WATCH_MS)
    this.watch.unref?.()
  }

  private unwatch(): void {
    if (this.watch) clearInterval(this.watch)
    this.watch = null
  }

  private async leaveGate(): Promise<void> {
    const gate = this.gate
    this.gate = null
    this.joining = Promise.resolve(null)
    await gate?.leave(this.channel)
  }
}
