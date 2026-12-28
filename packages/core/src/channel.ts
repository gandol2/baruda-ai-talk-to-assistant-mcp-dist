/**
 * ai-talk channel core — the HTTP protocol, pairing and security state machine.
 *
 * Ported from claude-talk-to-assistant-mcp/plugin/server.ts (Apache-2.0), keeping the exact
 * proven rules:
 *   /guide   GET   protocol doc with {address},{guide_key},{max_wait}; public only while a code is alive;
 *                  needs Bearer token once paired; 403 when closed.
 *   /pair    POST  {"code","guide_key"} → {"token","session":{name,id,project}}; single-use 4-digit code,
 *                  3 wrong tries void it, wrong guide_key → 400 without consuming an attempt.
 *   /message POST  {"id","text","user"} → 202, idempotent by id, Bearer required.
 *   /events  GET   long polling (after, wait ≤ max_wait), 30 req/min → 429 with retry_after.
 *   /session GET   lightweight read-only {"name","id","project","agent"}, Bearer required.
 *   /close   POST  assistant closes the channel itself, Bearer required.
 * Origin header → 403. Error responses never echo request values: fixed hint + retry / closed / retry_after.
 *
 * The session side (coding agent) and the tunnel are injected: adapters provide a SessionIdentity,
 * a SessionSink and a Tunnel (QuickTunnel by default). The core holds state in memory only.
 */

import { randomBytes as nodeRandomBytes, randomInt as nodeRandomInt, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  ClosedNotice,
  CloseReason,
  CoreRequest,
  CoreResponse,
  InboundMeta,
  OutboundEvent,
  PairingState,
  SessionIdentity,
  SessionInfo,
  SessionSink,
  StatusEvent,
  Tunnel,
  TunnelStatus,
} from './types.ts'

export const DEFAULT_MAX_WAIT = 25
export const ABSOLUTE_MAX_WAIT = 50
export const DEFAULT_POLL_LIMIT = 30
export const DEFAULT_FAILED_LIMIT = 10
export const DEFAULT_MAX_CODE_TRIES = 3
export const DEFAULT_MIN_CODE_SECONDS = 15
export const DEFAULT_MAX_CODE_SECONDS = 600
export const DEFAULT_CODE_SECONDS = 120
export const DEFAULT_CLOSE_GRACE_MS = 400

/** Fixed, request-independent hints. They only ever ask the assistant to stop, wait, retry once, or ask the user. */
export const HINTS = {
  guideNeedsToken:
    'An assistant is already connected, so this guide is no longer public. If you are that assistant, request it again with your session token: GET <this address> with header "Authorization: Bearer <token>". If you are not connected, ask the user to open the channel again and give you the new code.',
  codeExpired:
    'The connection code for this channel has expired, so the guide is closed. Tell the user: "The code expired before I could connect. Please open the channel again and give me the new invite." Do not retry until you have it.',
  closed:
    'This channel is closed. Do not retry. If the user wants you to continue, ask them to open the channel again in their coding agent session and give you the new code.',
  unauthorized:
    'Your token is not valid (the session restarted, the channel was reopened, or another connection replaced yours). Stop. Do not retry. Ask the user for a new code if they want you to continue.',
  wrongCode: 'The connection code is wrong. Check the 4 digits with the user. Three wrong attempts void the code.',
  throttled: 'Too many failed attempts. Wait until retry_after seconds have passed, then retry once.',
  pollThrottled:
    'Too many /events requests. Poll only while waiting for an answer, using the wait parameter. Wait until retry_after seconds have passed, then retry once.',
  notFound:
    'Unknown path. This channel only has /guide, /pair, /message, /events, /session and /close. Do not retry this request.',
  notDelivered:
    'The session did not accept the message. Retry once after a few seconds with the same id. If it fails again, stop and tell the user.',
} as const

export const CLOSE_HINT: Record<CloseReason, string> = {
  user_closed:
    'The user closed this channel. Stop sending requests. Do not retry. Tell the user once; they will give you a new code when they want you back.',
  session_ended:
    'The coding agent session ended, so this channel is gone. Stop sending requests. Do not retry. Wait until the user gives you a new code.',
  assistant_closed:
    'You closed this channel. Stop sending requests. The user will give you a new code when they want you back.',
}

const AGENT_TITLES: Record<string, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  'pi-agent': 'Pi Agent',
}

export function agentTitle(agent: string): string {
  return AGENT_TITLES[agent] ?? agent
}

export interface ChannelOptions {
  session: SessionIdentity
  sink: SessionSink
  /** Tunnel used for non-local opens. Omit to allow local mode only. */
  tunnel?: Tunnel | null
  /** Local port the HTTP server listens on (set again via setPort once bound). */
  port?: number
  /** Max /events wait in seconds (default 25, capped at 50). */
  maxWaitSeconds?: number
  /** /events requests allowed per minute before 429 (default 30). */
  pollLimitPerMinute?: number
  /** Failed auth/pair attempts allowed per minute before 429 (default 10). */
  failedLimitPerMinute?: number
  maxCodeTries?: number
  minCodeSeconds?: number
  maxCodeSeconds?: number
  defaultCodeSeconds?: number
  /** Invite language: 'ko' or 'en'. Default from AI_TALK_LANG / locale. */
  lang?: 'ko' | 'en'
  /** Protocol guide template. Default: PROTOCOL.md at the repository root. */
  protocolText?: string
  /** How long closeChannel waits for a closed notice to flush to waiting /events requests. */
  closeGraceMs?: number
  now?: () => number
  randomBytes?: (n: number) => Buffer
  randomInt?: (max: number) => number
  log?: (line: string) => void
}

export interface OpenChannelOptions {
  seconds?: number
  /** true → no tunnel; address is http://127.0.0.1:<port>/<slug> (this PC only). */
  local?: boolean
}

export type OpenChannelResult =
  | {
      ok: true
      session: SessionInfo
      address: string
      code: string
      seconds: number
      local: boolean
      invite: string
      /** true when an assistant was already connected (the new code will cut it). */
      warning: boolean
      /** true when the address was reused (channel was already open). */
      reusedAddress: boolean
    }
  | { ok: false; stage: 'tunnel'; error: string; detail: string }

export interface ChannelStatus {
  open: boolean
  session: SessionInfo
  address: string
  connected: boolean
  lastSeenAgoSeconds: number | null
  code: { code: string; secondsLeft: number } | null
  tunnel: TunnelStatus | null
}

function sameSecret(x: string, y: string): boolean {
  const a = Buffer.from(x)
  const b = Buffer.from(y)
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

export function detectLang(value?: string): 'ko' | 'en' {
  const v = (value ?? Intl.DateTimeFormat().resolvedOptions().locale ?? '').toLowerCase()
  return v.startsWith('ko') ? 'ko' : 'en'
}

/** Load the PROTOCOL.md guide template from the repository root (or AI_TALK_PROTOCOL_PATH). */
export function loadProtocolDoc(env: NodeJS.ProcessEnv = process.env): string {
  const candidates: string[] = []
  if (env.AI_TALK_PROTOCOL_PATH) candidates.push(env.AI_TALK_PROTOCOL_PATH)
  // packages/core/src/channel.ts -> ../../../PROTOCOL.md (repository root)
  candidates.push(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'PROTOCOL.md'))
  candidates.push(join(process.cwd(), 'PROTOCOL.md'))
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {}
  }
  return 'Protocol document is missing.'
}

export class Channel {
  readonly session: SessionIdentity
  readonly sink: SessionSink
  readonly tunnel: Tunnel | null
  readonly maxWait: number
  readonly maxCodeTries: number
  readonly pollLimit: number
  readonly failedLimit: number
  readonly lang: 'ko' | 'en'

  private readonly minCodeSeconds: number
  private readonly maxCodeSeconds: number
  private readonly defaultCodeSeconds: number
  private readonly closeGraceMs: number
  private readonly nowFn: () => number
  private readonly randomBytesFn: (n: number) => Buffer
  private readonly randomIntFn: (max: number) => number
  private readonly logFn: (line: string) => void
  private protocolText: string | null

  private port: number
  private open = false
  private key = ''
  private pairing: PairingState | null = null
  private guideKey = ''
  private slug = ''
  private address = ''
  private lastSeen = 0

  private outbox: OutboundEvent[] = []
  private seq = 0
  private waiters: (() => void)[] = []
  private closedNotice: ClosedNotice | null = null
  private seen = new Set<string>()

  private failWindow = 0
  private fails = 0
  private pollWindow = 0
  private polls = 0

  constructor(options: ChannelOptions) {
    this.session = options.session
    this.sink = options.sink
    this.tunnel = options.tunnel ?? null
    this.port = options.port ?? 0
    this.maxWait = Math.max(1, Math.min(Math.floor(Number(options.maxWaitSeconds ?? DEFAULT_MAX_WAIT)) || DEFAULT_MAX_WAIT, ABSOLUTE_MAX_WAIT))
    this.pollLimit = options.pollLimitPerMinute ?? DEFAULT_POLL_LIMIT
    this.failedLimit = options.failedLimitPerMinute ?? DEFAULT_FAILED_LIMIT
    this.maxCodeTries = options.maxCodeTries ?? DEFAULT_MAX_CODE_TRIES
    this.minCodeSeconds = options.minCodeSeconds ?? DEFAULT_MIN_CODE_SECONDS
    this.maxCodeSeconds = options.maxCodeSeconds ?? DEFAULT_MAX_CODE_SECONDS
    this.defaultCodeSeconds = options.defaultCodeSeconds ?? DEFAULT_CODE_SECONDS
    this.closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS
    this.lang = options.lang ?? detectLang(process.env.AI_TALK_LANG ?? process.env.REMOTE_ASSISTANT_LANG)
    this.protocolText = options.protocolText ?? null
    this.nowFn = options.now ?? (() => Date.now())
    this.randomBytesFn = options.randomBytes ?? nodeRandomBytes
    this.randomIntFn = options.randomInt ?? nodeRandomInt
    this.logFn = options.log ?? (() => {})
  }

  setPort(port: number): void {
    this.port = port
  }

  get portNumber(): number {
    return this.port
  }

  get isOpen(): boolean {
    return this.open
  }

  get hasKey(): boolean {
    return !!this.key
  }

  get addressValue(): string {
    return this.address
  }

  /** Current session info. `name` is read fresh on every call (chatroom renames show up immediately). */
  sessionInfo(): SessionInfo {
    return {
      name: this.session.name() || '',
      id: this.session.id(),
      project: this.session.project,
      agent: this.session.agent,
    }
  }

  sessionLabel(): string {
    return this.session.name() || this.session.project
  }

  private log(line: string): void {
    this.logFn(line)
  }

  private invite(addr: string, code: string, seconds: number): string {
    const title = agentTitle(this.session.agent)
    return this.lang === 'ko'
      ? `내 ${title} 세션에 연결해 줘. 먼저 읽기: ${addr}/guide\n연결 코드: ${code} (${seconds}초, 1회용)`
      : `Connect to my ${title} session. Read first: ${addr}/guide\nCode: ${code} (${seconds} s, one-time)`
  }

  protocolDoc(): string {
    if (this.protocolText === null) this.protocolText = loadProtocolDoc()
    return this.protocolText
      .replaceAll('{address}', this.address)
      .replaceAll('{guide_key}', this.guideKey)
      .replaceAll('{max_wait}', String(this.maxWait))
  }

  // ── outbound events (the assistant reads them through /events)
  private emit(event: Omit<Extract<OutboundEvent, { seq: number }>, 'seq' | 'ts'>): number {
    const row = { seq: ++this.seq, ts: new Date(this.nowFn()).toISOString(), ...event } as OutboundEvent
    this.outbox.push(row)
    if (this.outbox.length > 500) this.outbox.shift()
    this.wakeWaiters()
    return this.seq
  }

  private wakeWaiters(): void {
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w()
  }

  /** Session answered. Returns the event seq, or null when the channel is closed / no assistant connected. */
  emitReply(text: string, replyTo?: string): number | null {
    if (!this.open || !this.key) return null
    return this.emit({ type: 'reply', text, ...(replyTo ? { reply_to: replyTo } : {}) })
  }

  /** A tool call is waiting for the user's approval. Notification only — there is no approval path back. */
  emitApprovalNeeded(payload: { tool_name: string; description: string }): number | null {
    if (!this.open || !this.key) return null
    return this.emit({
      type: 'approval_needed',
      tool_name: payload.tool_name,
      description: payload.description,
      how: 'A tool call is waiting for approval. Ask the user to approve it in their coding agent session (terminal or mobile). You cannot approve it.',
    })
  }

  private async notifyStatus(event: StatusEvent, content: string): Promise<void> {
    try {
      await this.sink.notifyStatus(event, content)
    } catch (err) {
      this.log(`status notice failed: ${err instanceof Error ? err.message : err}`)
    }
  }

  // ── opening / closing
  async openChannel(options: OpenChannelOptions = {}): Promise<OpenChannelResult> {
    const seconds = Math.max(
      this.minCodeSeconds,
      Math.min(this.maxCodeSeconds, Math.round(Number(options.seconds ?? this.defaultCodeSeconds)) || this.defaultCodeSeconds),
    )
    const local = options.local === true

    const switched = this.session.refresh ? this.session.refresh() : false
    if (switched && this.key) {
      this.key = ''
      this.outbox = []
      this.wakeWaiters()
    }

    const hadAddress = !!this.address
    const wasLocal = this.address.startsWith('http://127.0.0.1') || this.address.startsWith('http://localhost')
    const reusedAddress = this.open && !!this.slug && wasLocal === local && !switched
    if (!reusedAddress) {
      if (this.tunnel) await this.tunnel.stop()
      this.slug = `${this.session.id()}-${this.randomBytesFn(8).toString('hex')}`
      if (local) {
        this.address = `http://127.0.0.1:${this.port}/${this.slug}`
      } else {
        if (!this.tunnel) {
          this.slug = ''
          this.address = ''
          return {
            ok: false,
            stage: 'tunnel',
            error: 'No tunnel is configured for internet access. Use local mode (this PC only) or configure a tunnel.',
            detail: '',
          }
        }
        try {
          const started = await this.tunnel.start(this.port)
          this.address = `${started.url.replace(/\/+$/, '')}/${this.slug}`
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          this.slug = ''
          this.address = ''
          return { ok: false, stage: 'tunnel', error: 'Could not open the channel — the tunnel failed.', detail }
        }
      }
    }

    this.guideKey = this.randomBytesFn(4).toString('hex')
    const code = String(this.randomIntFn(10000)).padStart(4, '0')
    this.pairing = { code, expiresAt: this.nowFn() + seconds * 1000, tries: 0 }
    this.open = true
    this.closedNotice = null
    this.log(`채널 열림: ${this.address}`)

    return {
      ok: true,
      session: this.sessionInfo(),
      address: this.address,
      code,
      seconds,
      local,
      invite: this.invite(this.address, code, seconds),
      warning: !!this.key,
      reusedAddress: reusedAddress && hadAddress,
    }
  }

  /**
   * Close the channel. Waiting /events requests get a final `closed` event first, then the tunnel
   * is stopped. Token, pairing code and buffered events are dropped.
   */
  async closeChannel(reason: CloseReason = 'user_closed'): Promise<void> {
    const hadWaiters = this.waiters.length > 0
    this.closedNotice = { type: 'closed', reason, closed: true, retry: false, hint: CLOSE_HINT[reason] }
    this.open = false
    this.key = ''
    this.pairing = null
    this.outbox = []
    this.wakeWaiters()
    if (hadWaiters) await this.delay(this.closeGraceMs)
    if (this.tunnel) {
      try {
        await this.tunnel.stop()
      } catch (err) {
        this.log(`tunnel stop failed: ${err instanceof Error ? err.message : err}`)
      }
    }
    this.address = ''
    this.slug = ''
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => {
      setTimeout(resolve, ms)
    })
  }

  status(): ChannelStatus {
    if (this.session.refresh) this.session.refresh()
    const session = this.sessionInfo()
    const tunnel = this.tunnel ? this.tunnel.status() : null
    if (!this.open) {
      return { open: false, session, address: '', connected: false, lastSeenAgoSeconds: null, code: null, tunnel }
    }
    const left = this.pairing ? Math.max(0, Math.round((this.pairing.expiresAt - this.nowFn()) / 1000)) : 0
    return {
      open: true,
      session,
      address: this.address,
      connected: !!this.key,
      lastSeenAgoSeconds: this.lastSeen ? Math.round((this.nowFn() - this.lastSeen) / 1000) : null,
      code: this.pairing && left > 0 ? { code: this.pairing.code, secondsLeft: left } : null,
      tunnel,
    }
  }

  // ── rate limiting windows
  private failed(): void {
    const w = Math.floor(this.nowFn() / 60000)
    if (w !== this.failWindow) {
      this.failWindow = w
      this.fails = 0
    }
    this.fails++
  }

  private throttled(): boolean {
    return Math.floor(this.nowFn() / 60000) === this.failWindow && this.fails > this.failedLimit
  }

  private pollThrottled(): boolean {
    const w = Math.floor(this.nowFn() / 60000)
    if (w !== this.pollWindow) {
      this.pollWindow = w
      this.polls = 0
    }
    return ++this.polls > this.pollLimit
  }

  private retryAfter(): number {
    return 60 - Math.floor((this.nowFn() % 60000) / 1000)
  }

  // ── pairing
  private pair(given: string, givenGuideKey: string): { token: string } | { error: string; status: number } {
    if (!this.pairing) return { error: 'no pairing code is active', status: 403 }
    if (this.pairing.expiresAt < this.nowFn()) {
      this.pairing = null
      return { error: 'pairing code expired', status: 403 }
    }
    // Reading the guide to the end reveals guide_key. Missing/wrong does not consume a code attempt.
    if (!sameSecret(givenGuideKey.trim().toLowerCase(), this.guideKey)) {
      return {
        error: `guide_key is missing or wrong. Read the whole guide first: GET ${this.address}/guide — the guide_key value is at the end of it. Then send {"code":"...","guide_key":"..."}. This did not use up a code attempt.`,
        status: 400,
      }
    }
    if (!sameSecret(given.replace(/\D/g, ''), this.pairing.code)) {
      this.failed()
      if (++this.pairing.tries >= this.maxCodeTries) {
        this.pairing = null
        this.log('연결 코드를 여러 번 틀려 코드를 폐기했다')
      }
      return { error: 'wrong pairing code', status: 401 }
    }
    this.pairing = null // single use
    this.key = this.randomBytesFn(32).toString('base64url') // the previous key dies right here
    this.outbox = []
    this.log('연결 코드로 새 세션 키를 발급했다')
    return { token: this.key }
  }

  // ── HTTP routing
  async handle(req: CoreRequest): Promise<CoreResponse> {
    const json = (status: number, body: unknown): CoreResponse => ({
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      body: JSON.stringify(body),
    })
    const plain = (status: number, body: string): CoreResponse => ({
      status,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      body,
    })

    // Behind a tunnel the address may carry the slug before the route; match the last segment.
    const route = req.pathname.replace(/\/+$/, '').split('/').pop() ?? ''
    const method = req.method.toUpperCase()
    const header = (name: string): string => req.headers[name] ?? ''

    // /guide: public while a connection code is alive (or with a valid token); 403 otherwise.
    if (route === 'guide' && method === 'GET') {
      if (!this.open) return plain(403, HINTS.closed)
      const codeAlive = !!this.pairing && this.pairing.expiresAt > this.nowFn()
      const h = header('authorization')
      const authed = sameSecret(h.startsWith('Bearer ') ? h.slice(7) : '', this.key)
      if (codeAlive || authed) return plain(200, this.protocolDoc())
      return plain(403, this.key ? HINTS.guideNeedsToken : HINTS.codeExpired)
    }

    // Browser-originated requests (DNS rebinding and the like) are refused.
    if (header('origin')) return json(403, { error: 'forbidden' })
    if (this.throttled()) {
      return json(429, { error: 'too many failed attempts', retry: true, retry_after: this.retryAfter(), hint: HINTS.throttled })
    }
    if (!this.open) return json(403, { error: 'channel is closed by the user', closed: true, retry: false, hint: HINTS.closed })

    if (route === 'pair' && method === 'POST') {
      let body: { code?: unknown; guide_key?: unknown }
      try {
        body = JSON.parse(await req.bodyText())
      } catch {
        return json(400, { error: 'bad json' })
      }
      const r = this.pair(String(body.code ?? ''), String(body.guide_key ?? ''))
      if ('token' in r) {
        await this.notifyStatus('connected', 'A remote assistant has just connected to this session through the ai-talk channel.')
        const s = this.sessionInfo()
        return json(200, {
          token: r.token,
          session: { name: this.sessionLabel(), id: s.id, project: s.project },
          guide: `${this.address}/guide (readable with your token from now on)`,
        })
      }
      return json(r.status, r.status === 401 ? { error: r.error, retry: true, hint: HINTS.wrongCode } : { error: r.error })
    }

    const auth = header('authorization')
    if (!sameSecret(auth.startsWith('Bearer ') ? auth.slice(7) : '', this.key)) {
      this.failed()
      return json(401, { error: 'unauthorized', retry: false, hint: HINTS.unauthorized })
    }
    this.lastSeen = this.nowFn()

    // Lightweight read-only session info: lets a connected assistant check the (renamed) chatroom name.
    if (route === 'session' && method === 'GET') {
      const s = this.sessionInfo()
      return json(200, { name: s.name || s.project, id: s.id, project: s.project, agent: s.agent })
    }

    if (route === 'message' && method === 'POST') {
      let body: { id?: unknown; text?: unknown; user?: unknown }
      try {
        body = JSON.parse(await req.bodyText())
      } catch {
        return json(400, { error: 'bad json' })
      }
      const content = String(body.text ?? '').trim()
      if (!content) return json(400, { error: 'text required' })
      const id = String(body.id ?? `m${this.nowFn()}`)
        .replace(/[^\w.-]/g, '_')
        .slice(0, 64)
      if (this.seen.has(id)) return json(200, { id, duplicate: true })
      this.seen.add(id)
      const meta: InboundMeta = {
        message_id: id,
        user: String(body.user ?? 'assistant')
          .replace(/[^\w.-]/g, '_')
          .slice(0, 32),
        ts: new Date(this.nowFn()).toISOString(),
      }
      try {
        await this.sink.deliverMessage(content, meta)
      } catch (err) {
        this.seen.delete(id)
        this.log(`message not delivered: ${err instanceof Error ? err.message : err}`) // internal detail stays inside
        return json(503, { error: 'not delivered', retry: true, hint: HINTS.notDelivered })
      }
      // Note: the session gives no receipt. 202 only means "handed to the session side".
      return json(202, { id })
    }

    // The assistant closes the channel itself. Opening is user-only; closing only shrinks access.
    if (route === 'close' && method === 'POST') {
      const timer = setTimeout(() => {
        void this.closeChannel('assistant_closed').then(() =>
          this.notifyStatus('closed', 'The remote assistant closed the ai-talk channel. Its token is revoked. Open the channel again to use it.'),
        )
      }, 100)
      void timer
      return json(200, { closed: true, retry: false, hint: CLOSE_HINT.assistant_closed })
    }

    if (route === 'events' && method === 'GET') {
      if (this.pollThrottled()) {
        return json(429, { error: 'too many polls', retry: true, retry_after: this.retryAfter(), hint: HINTS.pollThrottled })
      }
      const rawAfter = Number(req.query.get('after') ?? 0)
      const after = Number.isFinite(rawAfter) ? rawAfter : 0
      const rawWait = Number(req.query.get('wait') ?? 0)
      const wait = Math.max(0, Math.min(Number.isFinite(rawWait) ? rawWait : 0, this.maxWait))
      if (wait > 0 && !this.outbox.some(e => e.seq > after)) {
        let resolveWait: (() => void) | null = null
        const waiterPromise = new Promise<void>(resolve => {
          resolveWait = resolve
          this.waiters.push(resolve)
        })
        let timer: ReturnType<typeof setTimeout> | null = null
        const timeoutPromise = new Promise<void>(resolve => {
          timer = setTimeout(resolve, wait * 1000)
        })
        await Promise.race([waiterPromise, timeoutPromise])
        if (timer) clearTimeout(timer)
        if (resolveWait) this.waiters = this.waiters.filter(w => w !== resolveWait)
        // Closed while waiting: this is a `closed` event, not an error.
        if (!this.open) return json(200, { events: this.closedNotice ? [this.closedNotice] : [], last: this.seq, closed: true })
      }
      return json(200, { events: this.outbox.filter(e => e.seq > after), last: this.seq })
    }

    return json(404, { error: 'not found', retry: false, hint: HINTS.notFound })
  }
}
