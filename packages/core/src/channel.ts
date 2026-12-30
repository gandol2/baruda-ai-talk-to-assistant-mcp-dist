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
import { classifyDnsFailure, createTunnelVerifier, PROBE_HEADER, TunnelVerifyError } from './ready.ts'
import type { TunnelProgress, TunnelProgressStage, TunnelVerifier } from './ready.ts'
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
/** Long enough for someone who has to find the assistant window and paste. */
export const DEFAULT_CODE_SECONDS = 300
export const DEFAULT_CLOSE_GRACE_MS = 400

const ROUTES = new Set(['guide', 'pair', 'message', 'events', 'session', 'close'])
/** How long openChannel waits for the public address to answer (cloudflared start included). */
export const DEFAULT_TUNNEL_TIMEOUT_MS = 120_000
/** Message ids remembered for duplicate detection (oldest forgotten first). */
export const DEFAULT_SEEN_LIMIT = 1000
export const DEFAULT_SILENT_NOTICE_MS = 90_000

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
    'Unknown path. This channel only has /guide, /pair, /message, /events, /session and /close, below the full address you were given. Do not retry this request. If the path was copied correctly, the address is old: ask the user for a new invite.',
  forbidden: 'Requests with an Origin header (from a browser page) are refused. Send the request without it. Do not retry it unchanged.',
  noCode:
    'No connection code is active: it was already used, voided or replaced. Do not retry. Ask the user to open the channel again and give you the new invite.',
  pairExpired: 'The connection code has expired. Do not retry. Ask the user to open the channel again and give you the new invite.',
  guideKey: 'Read the whole guide, then send the request once more with the guide_key found at the end of it.',
  badJson: 'The request body must be valid JSON. Correct it and send it once more.',
  textRequired: 'Send a non-empty "text" field and try once more.',
  internal: 'The channel could not process the request. Do not retry it unchanged; tell the user.',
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

/** How the user renames the current chat in each agent, in plain words. */
export function renameHint(agent: string, lang: 'ko' | 'en'): string {
  const command = agent === 'pi-agent' ? '/name' : '/rename'
  return lang === 'ko'
    ? `채팅방 이름을 바꾸려면 이 채팅창에 입력하세요: ${command} 원하는 이름`
    : `To rename this chat, type here: ${command} your-name`
}

/** One short line without characters that could break the copy block. */
function plainLabel(name: string): string {
  return name.replace(/[\p{C}\p{Zl}\p{Zp}`]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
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
  /** true → every open is local (no tunnel). Default: AI_TALK_LOCAL=1. */
  forceLocal?: boolean
  /** How long closeChannel waits for a closed notice to flush to waiting /events requests. */
  closeGraceMs?: number
  /** Checks that the public tunnel address answers. Default: createTunnelVerifier(). */
  verifyTunnel?: TunnelVerifier
  /** Overall limit for opening a tunnel. Default 120_000 ms. */
  tunnelTimeoutMs?: number
  /** Message ids remembered for duplicate detection. Default 1000. */
  seenLimit?: number
  /**
   * Set only by adapters whose instructions can get lost without an error. When the session shows no
   * activity for afterMs after the first message of a connection, /events gets one `notice` event.
   */
  silentNotice?: { afterMs: number; text: string }
  /** Called after the channel is closed (any reason) and its tunnel stopped. Adapters release the local port here. */
  onClosed?: () => void | Promise<void>
  now?: () => number
  randomBytes?: (n: number) => Buffer
  randomInt?: (max: number) => number
  log?: (line: string) => void
}

export interface OpenChannelOptions {
  seconds?: number
  /** true → no tunnel; address is http://127.0.0.1:<port>/<slug> (this PC only). */
  local?: boolean
  /** Overrides ChannelOptions.tunnelTimeoutMs for this open. */
  tunnelTimeoutMs?: number
  /** Called when the tunnel setup moves to another step. Errors thrown by it are ignored. */
  onProgress?: (progress: TunnelProgress) => void
}

/** Who holds a local port when opening failed with `port_in_use`. */
export interface PortInUseInfo {
  port: number
  /** Set only when another live ai-talk session holds the port (its parent process is alive). */
  sessionName?: string
  sessionId?: string
  agent?: string
}

/** Why opening failed, kept distinct so the user-facing text does not blame the internet for everything. */
export type OpenFailureCause =
  | 'busy'
  | 'dns_nxdomain'
  | 'dns_doh'
  | 'named_probe'
  | 'timeout'
  | 'tunnel_exit'
  | 'config'
  | 'port_in_use'
  | 'cancelled'
  | 'other'

export type OpenChannelResult =
  | {
      ok: true
      session: SessionInfo
      address: string
      code: string
      seconds: number
      local: boolean
      invite: string
      /** One plain sentence: how to rename this chat. */
      renameHint: string
      /** true when an assistant was already connected (the new code will cut it). */
      warning: boolean
      /** true when the address was reused (channel was already open). */
      reusedAddress: boolean
      /** 'quick-tunnel', 'named-tunnel', or null for local mode. */
      tunnelKind?: string | null
    }
  | { ok: false; stage: 'tunnel' | 'mode'; cause?: OpenFailureCause; verifyStage?: TunnelProgressStage; error: string; detail: string; portInUse?: PortInUseInfo }

export interface ChannelStatus {
  open: boolean
  /** true while openChannel is still setting up the address. closeChannel cancels it. */
  opening: boolean
  session: SessionInfo
  address: string
  connected: boolean
  lastSeenAgoSeconds: number | null
  code: { code: string; secondsLeft: number } | null
  tunnel: TunnelStatus | null
}

interface PendingOpen {
  local: boolean
  controller: AbortController
  listeners: Set<(progress: TunnelProgress) => void>
  result: Promise<OpenChannelResult>
}

/** Reject as soon as the signal aborts, without waiting for the work itself to notice. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

const LOCAL_ADDRESS_RE = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/

/** Turn a failed tunnel open into a user-distinguishable cause (429 / DNS NXDOMAIN / DoH / Named probe / timeout / exit / config). */
function classifyOpenFailure(input: {
  err: unknown
  signal: AbortSignal
  detail: string
  tunnelKind: string | null
  verifyStage: TunnelProgressStage | null
  verifyError: string
}): OpenFailureCause {
  const { err, signal, detail, tunnelKind, verifyError } = input
  if (/\b429\b|1015|too many/i.test(detail)) return 'busy'
  if (/AI_TALK_TUNNEL_TOKEN|AI_TALK_PUBLIC_URL/.test(detail)) return 'config'
  if (tunnelKind === 'named-tunnel' && /(token is not valid|invalid tunnel token|provided tunnel token|malformed token|unauthorized)/i.test(detail)) return 'config'
  if (err instanceof TunnelVerifyError) return err.cause
  if (signal.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? '')
    if (!/not reachable within/i.test(reason)) return 'cancelled'
    const stage = input.verifyStage ?? (/stage:\s*(dns|http|starting)/.exec(detail)?.[1] as TunnelProgressStage | undefined) ?? null
    if (stage === 'dns') return classifyDnsFailure(verifyError || detail)
    if (tunnelKind === 'named-tunnel' && stage === 'http') return 'named_probe'
    return 'timeout'
  }
  if (/did not print .* within/i.test(detail)) return 'timeout'
  if (/cloudflared|exited|ENOENT|EACCES|not found|install|다운로드|설치|SHA256|stopped|failed to start/i.test(detail)) return 'tunnel_exit'
  return 'other'
}

/** Short English label included in the tool result so the agent sees the exact cause. */
function openFailureLabel(cause: OpenFailureCause, verifyStage: TunnelProgressStage | null): string {
  switch (cause) {
    case 'busy':
      return 'Cloudflare rate limit: 429 too many requests for new Quick Tunnels'
    case 'dns_nxdomain':
      return 'Cloudflare Quick Tunnel hostname is not published in DNS yet (NXDOMAIN)'
    case 'dns_doh':
      return 'public DNS / DoH resolvers were unreachable or blocked'
    case 'named_probe':
      return `Named Tunnel public address did not reach this channel (probe failed, stage ${verifyStage ?? 'http'}) — check AI_TALK_PUBLIC_URL, AI_TALK_TUNNEL_TOKEN, the Cloudflare Public Hostname service (http://127.0.0.1:<AI_TALK_PORT or 43100>) and that the local port is listening`
    case 'timeout':
      return `timed out during stage ${verifyStage ?? 'starting'}`
    case 'tunnel_exit':
      return 'cloudflared exited unexpectedly or failed to start'
    case 'config':
      return 'invalid or missing AI_TALK_TUNNEL_TOKEN / AI_TALK_PUBLIC_URL'
    case 'port_in_use':
      return 'local port is already in use'
    case 'cancelled':
      return 'cancelled'
    default:
      return 'tunnel error'
  }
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
  private readonly forceLocal: boolean
  private readonly verifyTunnel: TunnelVerifier
  private readonly tunnelTimeoutMs: number
  private readonly seenLimit: number
  private readonly silentNotice: { afterMs: number; text: string } | null
  private readonly onClosed: (() => void | Promise<void>) | null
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

  private pending: PendingOpen | null = null
  private closing: Promise<void> | null = null
  private probe: { slug: string; nonce: string } | null = null
  /** Slug of the previous address, kept only to tell its assistant that the channel closed. */
  private lastSlug = ''
  private silentTimer: ReturnType<typeof setTimeout> | null = null
  /** The session showed activity, or the notice was sent: nothing more for this connection. */
  private silentDone = false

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
    this.forceLocal = options.forceLocal ?? process.env.AI_TALK_LOCAL === '1'
    this.verifyTunnel = options.verifyTunnel ?? createTunnelVerifier()
    this.tunnelTimeoutMs = options.tunnelTimeoutMs ?? DEFAULT_TUNNEL_TIMEOUT_MS
    this.seenLimit = Math.max(1, options.seenLimit ?? DEFAULT_SEEN_LIMIT)
    this.silentNotice = options.silentNotice ?? null
    this.onClosed = options.onClosed ?? null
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

  /** Is this first path segment the address of this channel (open, being checked, or just closed)? */
  ownsSlug(slug: string): boolean {
    return sameSecret(slug, this.slug) || sameSecret(slug, this.probe?.slug ?? '') || sameSecret(slug, this.lastSlug)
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
    const label = plainLabel(this.sessionLabel()) || this.session.id()
    return this.lang === 'ko'
      ? `내 ${title} 세션에 연결해 줘. 먼저 읽기: ${addr}/guide\n연결 코드: ${code} (${seconds}초, 1회용)\n채팅방 이름: ${label}`
      : `Connect to my ${title} session. Read first: ${addr}/guide\nCode: ${code} (${seconds} s, one-time)\nChat name: ${label}`
  }

  protocolDoc(): string {
    if (this.protocolText === null) this.protocolText = loadProtocolDoc()
    // PROTOCOL.md carries one "About this address" text per mode between <!-- tunnel --> / <!-- local --> / <!-- named -->.
    const mode = LOCAL_ADDRESS_RE.test(this.address) ? 'local' : this.tunnel?.kind === 'named-tunnel' ? 'named' : 'tunnel'
    return this.protocolText
      .replace(/<!-- (tunnel|local|named) -->\r?\n([\s\S]*?)<!-- \/\1 -->\r?\n?/g, (_all, kind: string, body: string) => (kind === mode ? body : ''))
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
    this.markSessionActive()
    if (!this.open || !this.key) return null
    return this.emit({ type: 'reply', text, ...(replyTo ? { reply_to: replyTo } : {}) })
  }

  /** A tool call is waiting for the user's approval. Notification only — there is no approval path back. */
  emitApprovalNeeded(payload: { tool_name: string; description: string }): number | null {
    this.markSessionActive()
    if (!this.open || !this.key) return null
    return this.emit({
      type: 'approval_needed',
      tool_name: payload.tool_name,
      description: payload.description,
      how: 'A tool call is waiting for approval. Ask the user to approve it in their coding agent session (terminal or mobile). You cannot approve it.',
    })
  }

  /**
   * The session did something, so it is receiving the channel. Cancels a waiting silent notice.
   * Activity before the first message of a connection says nothing about delivery and is ignored.
   */
  markSessionActive(): void {
    if (!this.silentTimer) return
    this.clearSilentTimer()
    this.silentDone = true
  }

  private clearSilentTimer(): void {
    if (this.silentTimer) clearTimeout(this.silentTimer)
    this.silentTimer = null
  }

  /** Returns true when this call started the timer. */
  private armSilentNotice(): boolean {
    const notice = this.silentNotice
    if (!notice || this.silentDone || this.silentTimer) return false
    this.silentTimer = setTimeout(() => {
      this.silentTimer = null
      this.silentDone = true
      if (this.open && this.key) this.emit({ type: 'notice', code: 'session_silent', text: notice.text })
    }, notice.afterMs)
    this.silentTimer.unref?.()
    return true
  }

  private async notifyStatus(event: StatusEvent, content: string): Promise<void> {
    try {
      await this.sink.notifyStatus(event, content)
    } catch (err) {
      this.log(`status notice failed: ${err instanceof Error ? err.message : err}`)
    }
  }

  // ── opening / closing
  /**
   * Open the channel (or issue a new code on the open one). A non-local open returns only after the
   * public address was seen answering; the code and its expiry start then. While that is going on
   * the channel is closed to everyone. A second call in the same mode joins the running one.
   */
  async openChannel(options: OpenChannelOptions = {}): Promise<OpenChannelResult> {
    const seconds = Math.max(
      this.minCodeSeconds,
      Math.min(this.maxCodeSeconds, Math.round(Number(options.seconds ?? this.defaultCodeSeconds)) || this.defaultCodeSeconds),
    )
    const local = options.local === true || this.forceLocal

    const switched = this.session.refresh ? this.session.refresh() : false
    if (switched && this.key) this.dropConnection()

    while (this.closing || this.pending) {
      if (this.closing) {
        await this.closing
      } else if (this.pending) {
        if (this.pending.local === local && !switched) {
          if (options.onProgress) this.pending.listeners.add(options.onProgress)
          return this.pending.result
        }
        await this.cancelPending('a newer open request replaced this one')
      }
    }

    // Never turn an open channel from "this PC only" into an internet address (or back) as a side effect:
    // a stray call without `local` would expose it and drop the connected assistant.
    if (this.open && !switched && !!this.address && LOCAL_ADDRESS_RE.test(this.address) !== local) {
      return {
        ok: false,
        stage: 'mode',
        error: local
          ? 'The channel is already open in internet mode and was left as it is. To use local mode, close it first (channel_off), then open it again.'
          : 'The channel is already open in local mode (this PC only) and was left as it is. To make it reachable from the internet, the user must close it first (channel_off), then open it again.',
        detail: '',
      }
    }

    // A dead tunnel leaves a dead address: open a new one instead of handing it out again.
    const reusedAddress =
      this.open &&
      !!this.slug &&
      LOCAL_ADDRESS_RE.test(this.address) === local &&
      !switched &&
      (local || this.tunnel?.status().state !== 'failed')
    if (reusedAddress) return this.issueCode(seconds, local, true)

    const pending: PendingOpen = {
      local,
      controller: new AbortController(),
      listeners: new Set(options.onProgress ? [options.onProgress] : []),
      result: undefined as unknown as Promise<OpenChannelResult>,
    }
    this.pending = pending
    pending.result = this.openNewAddress(pending, seconds, options.tunnelTimeoutMs ?? this.tunnelTimeoutMs).finally(() => {
      if (this.pending === pending) this.pending = null
    })
    return pending.result
  }

  private issueCode(seconds: number, local: boolean, reusedAddress: boolean): OpenChannelResult {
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
      renameHint: renameHint(this.session.agent, this.lang),
      warning: !!this.key,
      reusedAddress,
      tunnelKind: local ? null : (this.tunnel?.kind ?? null),
    }
  }

  private async openNewAddress(pending: PendingOpen, seconds: number, timeoutMs: number): Promise<OpenChannelResult> {
    const { local, controller } = pending
    const { signal } = controller
    const startedAt = Date.now()
    let lastMessage = ''
    let lastVerifyStage: TunnelProgressStage | null = null
    let lastVerifyError = ''
    let lastProgressStage: TunnelProgressStage | null = null
    const progress = (stage: TunnelProgressStage, message: string): void => {
      lastProgressStage = stage
      if (message === lastMessage || signal.aborted) return
      lastMessage = message
      const row: TunnelProgress = { stage, message, elapsedMs: Date.now() - startedAt }
      this.log(`tunnel: ${message} (${Math.round(row.elapsedMs / 1000)} s)`)
      for (const listener of pending.listeners) {
        try {
          listener(row)
        } catch {}
      }
    }

    // Nothing can pair until the new address is ready.
    this.open = false
    this.pairing = null
    this.forgetAddress()

    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      if (this.tunnel) await this.tunnel.stop()
      signal.throwIfAborted()
      const slug = `${this.session.id()}-${this.randomBytesFn(8).toString('hex')}`
      let base: string
      if (local) {
        base = `http://127.0.0.1:${this.port}`
      } else {
        const tunnel = this.tunnel
        if (!tunnel) {
          this.dropConnection()
          return {
            ok: false,
            stage: 'tunnel',
            error: 'No tunnel is configured for internet access. Use local mode (this PC only) or configure a tunnel.',
            detail: '',
          }
        }
        timer = setTimeout(() => controller.abort(new Error(`not reachable within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)
        progress('starting', 'starting the tunnel')
        const starting = tunnel.start(this.port)
        // A tunnel that comes up after we gave up must not stay on.
        starting.then(
          () => {
            if (signal.aborted && !this.pending && !this.open) void tunnel.stop()
          },
          () => {},
        )
        const started = await abortable(starting, signal)
        base = started.url.replace(/\/+$/, '')
        this.probe = { slug, nonce: this.randomBytesFn(16).toString('hex') }
        await abortable(
          this.verifyTunnel({
            url: base,
            probePath: `/${slug}/guide`,
            nonce: this.probe.nonce,
            signal,
            isAlive: () => tunnel.status().state !== 'failed',
            progress,
            tunnelKind: tunnel.kind,
            tunnelError: () => tunnel.status().error,
            note: (verifyStage, verifyError) => {
              if (!verifyError) return
              lastVerifyStage = verifyStage
              lastVerifyError = verifyError
            },
          }),
          signal,
        )
      }
      signal.throwIfAborted()
      this.slug = slug
      this.address = `${base}/${slug}`
      if (!local) progress('ready', 'the public address is answering')
      return this.issueCode(seconds, local, false)
    } catch (err) {
      const caught = signal.aborted ? signal.reason : err
      let detail = caught instanceof Error ? caught.message : String(caught)
      if (/status(?: code)?:? "?429/i.test(detail)) {
        detail = `Cloudflare is limiting new Quick Tunnels from this network (429, too many requests). Wait a few minutes, then try again.\n${detail}`
      }
      if (signal.aborted) {
        if (lastVerifyStage && lastVerifyError) detail += ` (stage: ${lastVerifyStage}, last error: ${lastVerifyError})`
        else if (lastMessage) detail += ` (last step: ${lastMessage})`
      } else if (err instanceof TunnelVerifyError) {
        if (!/\(stage:/.test(detail)) detail += ` (stage: ${err.stage}${err.lastError ? `, last error: ${err.lastError}` : ''})`
      } else if (lastVerifyStage && lastVerifyError) {
        detail += ` (stage: ${lastVerifyStage}, last error: ${lastVerifyError})`
      } else {
        detail += ` (stage: ${lastVerifyStage ?? 'starting'})`
      }
      const tunnelKind = this.tunnel?.kind ?? null
      const observedStage = lastVerifyStage ?? lastProgressStage
      const failureCause = classifyOpenFailure({
        err,
        signal,
        detail,
        tunnelKind,
        verifyStage: observedStage,
        verifyError: lastVerifyError,
      })
      let verifyStage: TunnelProgressStage | null = observedStage
      if (!verifyStage && err instanceof TunnelVerifyError) verifyStage = err.stage
      if (!verifyStage && (failureCause === 'busy' || failureCause === 'timeout' || failureCause === 'tunnel_exit' || failureCause === 'config')) {
        verifyStage = 'starting'
      }
      try {
        await this.tunnel?.stop()
      } catch (stopErr) {
        this.log(`tunnel stop failed: ${stopErr instanceof Error ? stopErr.message : stopErr}`)
      }
      this.dropConnection()
      this.log(`채널을 열지 못했다: ${detail}`)
      const where = verifyStage ? `, stage: ${verifyStage}` : ''
      return {
        ok: false,
        stage: 'tunnel',
        cause: failureCause,
        ...(verifyStage ? { verifyStage } : {}),
        error: `The tunnel failed [cause: ${failureCause}${where}] — ${openFailureLabel(failureCause, verifyStage)}. It is off now; try again, or use local mode to keep the channel on this PC only.`,
        detail,
      }
    } finally {
      // Stops a verifier that is still running after a failure.
      controller.abort(new Error('open finished'))
      if (timer) clearTimeout(timer)
      this.probe = null
    }
  }

  private dropConnection(): void {
    this.key = ''
    this.outbox = []
    this.resetInbound()
    this.wakeWaiters()
  }

  private forgetAddress(): void {
    if (this.slug) this.lastSlug = this.slug
    this.address = ''
    this.slug = ''
  }

  private async cancelPending(reason: string): Promise<void> {
    const pending = this.pending
    if (!pending) return
    pending.controller.abort(new Error(reason))
    await pending.result.catch(() => {})
  }

  /** Resolves when a close that is under way (also one the assistant asked for) has finished. */
  async settled(): Promise<void> {
    await this.closing
  }

  /**
   * Close the channel. Waiting /events requests get a final `closed` event first, then the tunnel
   * is stopped. Token, pairing code and buffered events are dropped. An open that is still in
   * progress is cancelled.
   */
  async closeChannel(reason: CloseReason = 'user_closed'): Promise<void> {
    const work = this.close(reason)
    this.closing = work
    try {
      await work
    } finally {
      if (this.closing === work) this.closing = null
    }
  }

  private async close(reason: CloseReason): Promise<void> {
    const cancelled = this.cancelPending('the channel was closed while it was opening')
    const hadWaiters = this.waiters.length > 0
    this.closedNotice = { type: 'closed', reason, closed: true, retry: false, hint: CLOSE_HINT[reason] }
    this.open = false
    this.pairing = null
    this.dropConnection()
    await cancelled
    if (hadWaiters) await this.delay(this.closeGraceMs)
    if (this.tunnel) {
      try {
        await this.tunnel.stop()
      } catch (err) {
        this.log(`tunnel stop failed: ${err instanceof Error ? err.message : err}`)
      }
    }
    this.forgetAddress()
    if (this.onClosed) {
      try {
        await this.onClosed()
      } catch (err) {
        this.log(`onClosed failed: ${err instanceof Error ? err.message : err}`)
      }
    }
  }

  /** Forget what the previous connection sent: message ids and instructions not yet read. */
  private resetInbound(): void {
    this.seen.clear()
    this.clearSilentTimer()
    this.silentDone = false
    try {
      this.sink.onReset?.()
    } catch (err) {
      this.log(`sink reset failed: ${err instanceof Error ? err.message : err}`)
    }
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
    const opening = !!this.pending
    if (!this.open) {
      return { open: false, opening, session, address: '', connected: false, lastSeenAgoSeconds: null, code: null, tunnel }
    }
    const left = this.pairing ? Math.max(0, Math.round((this.pairing.expiresAt - this.nowFn()) / 1000)) : 0
    return {
      open: true,
      opening,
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
  private pair(given: string, givenGuideKey: string): { token: string } | { status: number; error: string; retry: boolean; hint: string } {
    const noCode = { status: 403, error: 'no pairing code is active', retry: false, hint: HINTS.noCode }
    if (!this.pairing) return noCode
    if (this.pairing.expiresAt < this.nowFn()) {
      this.pairing = null
      return { status: 403, error: 'pairing code expired', retry: false, hint: HINTS.pairExpired }
    }
    // Reading the guide to the end reveals guide_key. Missing/wrong does not consume a code attempt.
    if (!sameSecret(givenGuideKey.trim().toLowerCase(), this.guideKey)) {
      return {
        error: `guide_key is missing or wrong. Read the whole guide first: GET ${this.address}/guide — the guide_key value is at the end of it. Then send {"code":"...","guide_key":"..."}. This did not use up a code attempt.`,
        status: 400,
        retry: true,
        hint: HINTS.guideKey,
      }
    }
    if (!sameSecret(given.replace(/\D/g, ''), this.pairing.code)) {
      this.failed()
      if (++this.pairing.tries >= this.maxCodeTries) {
        this.pairing = null
        this.log('연결 코드를 여러 번 틀려 코드를 폐기했다')
      }
      return { status: 401, error: 'wrong pairing code', retry: true, hint: HINTS.wrongCode }
    }
    this.pairing = null // single use
    this.key = this.randomBytesFn(32).toString('base64url') // the previous key dies right here
    this.outbox = []
    this.resetInbound()
    this.wakeWaiters()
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

    const closed = (): CoreResponse => json(403, { error: 'channel is closed by the user', closed: true, retry: false, hint: HINTS.closed })
    const unauthorized = (): CoreResponse => json(401, { error: 'unauthorized', retry: false, hint: HINTS.unauthorized })

    // Only /<slug>/<route> exists. Anything else is a plain 404 and never counts as a failed attempt,
    // so someone who only knows the host cannot read the guide or lock the assistant out.
    const [, slug, route] = /^\/([^/]+)\/([^/]+)$/.exec(req.pathname) ?? ['', '', '']
    const method = req.method.toUpperCase()
    const header = (name: string): string => req.headers[name] ?? ''

    // While a new tunnel address is being checked, its /guide only answers with the probe marker.
    if (this.probe && route === 'guide' && method === 'GET' && sameSecret(slug, this.probe.slug)) {
      const probe = plain(200, 'ai-talk channel is starting')
      probe.headers[PROBE_HEADER] = this.probe.nonce
      return probe
    }

    const known = sameSecret(slug, this.slug) || (!this.open && sameSecret(slug, this.lastSlug))
    if (!known || !ROUTES.has(route)) return json(404, { error: 'not found', retry: false, hint: HINTS.notFound })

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
    if (header('origin')) return json(403, { error: 'forbidden', retry: false, hint: HINTS.forbidden })
    if (this.throttled()) {
      return json(429, { error: 'too many failed attempts', retry: true, retry_after: this.retryAfter(), hint: HINTS.throttled })
    }
    if (!this.open) return closed()

    if (route === 'pair' && method === 'POST') {
      let body: { code?: unknown; guide_key?: unknown }
      try {
        body = JSON.parse(await req.bodyText())
      } catch {
        return json(400, { error: 'bad json', retry: true, hint: HINTS.badJson })
      }
      // Everything checked before reading the body may have changed while it was arriving.
      if (!this.open) return closed()
      if (!sameSecret(slug, this.slug)) return json(404, { error: 'not found', retry: false, hint: HINTS.notFound })
      const r = this.pair(String(body.code ?? ''), String(body.guide_key ?? ''))
      if ('token' in r) {
        const guide = `${this.address}/guide (readable with your token from now on)`
        await this.notifyStatus('connected', 'A remote assistant has just connected to this session through the ai-talk channel.')
        const s = this.sessionInfo()
        return json(200, {
          token: r.token,
          session: { name: this.sessionLabel(), id: s.id, project: s.project },
          guide,
        })
      }
      return json(r.status, { error: r.error, retry: r.retry, hint: r.hint })
    }

    const auth = header('authorization')
    if (!sameSecret(auth.startsWith('Bearer ') ? auth.slice(7) : '', this.key)) {
      this.failed()
      return unauthorized()
    }
    this.lastSeen = this.nowFn()
    // The connection this request belongs to. After any await, `this.key` may be another one.
    const token = this.key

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
        return json(400, { error: 'bad json', retry: true, hint: HINTS.badJson })
      }
      // A slow body must not carry the old token's message into a closed or re-paired channel.
      if (!this.open) return closed()
      if (this.key !== token) return unauthorized()
      const content = String(body.text ?? '').trim()
      if (!content) return json(400, { error: 'text required', retry: true, hint: HINTS.textRequired })
      const id = String(body.id ?? `m${this.nowFn()}`)
        .replace(/[^\w.-]/g, '_')
        .slice(0, 64)
      if (this.seen.has(id)) return json(200, { id, duplicate: true })
      this.seen.add(id)
      if (this.seen.size > this.seenLimit) this.seen.delete(this.seen.values().next().value as string)
      const meta: InboundMeta = {
        message_id: id,
        user: String(body.user ?? 'assistant')
          .replace(/[^\w.-]/g, '_')
          .slice(0, 32),
        ts: new Date(this.nowFn()).toISOString(),
      }
      // Armed before delivery, so a reply sent while delivering still cancels it.
      const armed = this.armSilentNotice()
      try {
        await this.sink.deliverMessage(content, meta)
      } catch (err) {
        // After a reconnect, `seen` and the timer belong to the new connection.
        if (this.key === token) {
          this.seen.delete(id)
          if (armed) this.clearSilentTimer()
        }
        this.log(`message not delivered: ${err instanceof Error ? err.message : err}`) // internal detail stays inside
        return json(503, { error: 'not delivered', retry: true, hint: HINTS.notDelivered })
      }
      // Note: the session gives no receipt. 202 only means "handed to the session side".
      return json(202, { id })
    }

    // The assistant closes the channel itself. Opening is user-only; closing only shrinks access.
    if (route === 'close' && method === 'POST') {
      const timer = setTimeout(() => {
        if (this.key !== token) return // closed or re-paired meanwhile: not this assistant's channel any more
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
        // Another assistant paired while this one waited: the events are no longer its to read.
        if (this.key !== token) return unauthorized()
      }
      return json(200, { events: this.outbox.filter(e => e.seq > after), last: this.seq })
    }

    return json(404, { error: 'not found', retry: false, hint: HINTS.notFound })
  }
}
