/**
 * Shared types for the ai-talk channel core.
 *
 * The core is runtime-agnostic: it uses only Node built-ins (node:http, node:crypto,
 * node:child_process, node:fs), so the same code runs under Bun (the user-facing runtime)
 * and under Node.js >= 22.18 (used for unit tests and for Node-based hosts).
 */

export type CloseReason = 'user_closed' | 'session_ended' | 'assistant_closed'

export type AgentKind = 'claude-code' | 'codex-cli' | 'pi-agent' | (string & {})

export interface SessionInfo {
  /** Display name of the chat session (may be empty — then the project is shown). */
  name: string
  /** Short session id (8 characters) used in the address slug. */
  id: string
  /** Project folder slug (display only). */
  project: string
  /** Which local CLI coding agent this session belongs to. */
  agent: AgentKind
}

/**
 * What the core needs to know about the coding-agent session it is attached to.
 * Adapters implement this; `name()` and `id()` may change over time (renamed chat,
 * session switched with /resume), so the core calls them when it needs a fresh value.
 */
export interface SessionIdentity {
  readonly agent: AgentKind
  readonly project: string
  /** Current short session id (8 chars). Called when a new address slug is built. */
  id(): string
  /** Current session display name, or '' when it has none. Read on every call. */
  name(): string
  /**
   * Optional. Called when the channel is opened or a status is requested.
   * An adapter uses it to notice that the user switched to another session inside the
   * same process (for example Claude Code /resume). Returns true if the session changed.
   */
  refresh?(): boolean
}

export interface InboundMeta {
  message_id: string
  user: string
  ts: string
}

export type StatusEvent = 'connected' | 'closed'

/**
 * The session side of the channel. The HTTP API pushes into the coding agent through this;
 * the adapter decides how (MCP channel notification, JSON-RPC turn, queue, ...).
 */
export interface SessionSink {
  /** Deliver an instruction from the remote assistant into the session. Throw if not accepted. */
  deliverMessage(content: string, meta: InboundMeta): Promise<void> | void
  /** A notice from the channel itself (not an instruction). Must not throw. */
  notifyStatus(event: StatusEvent, content: string): Promise<void> | void
  /**
   * Optional. The previous connection is gone: the channel closed, or a new assistant just paired.
   * Adapters that queue instructions must drop the undelivered ones here. Called before
   * notifyStatus('connected'). Must not throw.
   */
  onReset?(): void
}

export interface TunnelStartResult {
  /** Public base URL (no trailing slash), e.g. https://something.trycloudflare.com */
  url: string
  /** Tunnel provider name, e.g. 'quick-tunnel'. */
  kind: string
}

export interface TunnelStatus {
  kind: string
  state: 'stopped' | 'starting' | 'running' | 'failed'
  url: string | null
  pid: number | null
  startedAt: string | null
  error: string | null
  healthy: boolean
}

/**
 * Pluggable tunnel. Quick Tunnel (cloudflared) is the default; a Tailscale Funnel or a
 * named Cloudflare tunnel can be dropped in later without touching the channel core.
 */
export interface Tunnel {
  readonly kind: string
  start(port: number): Promise<TunnelStartResult>
  stop(): Promise<void> | void
  status(): TunnelStatus
}

/** Normalized HTTP request the channel core routes (headers must be lowercase keys). */
export interface CoreRequest {
  method: string
  pathname: string
  query: URLSearchParams
  headers: Record<string, string | undefined>
  bodyText(): Promise<string>
}

export interface CoreResponse {
  status: number
  headers: Record<string, string>
  body: string
}

export interface PairingState {
  code: string
  expiresAt: number
  tries: number
}

export interface ClosedNotice {
  type: 'closed'
  reason: CloseReason
  closed: true
  retry: false
  hint: string
}

export type OutboundEvent =
  | { seq: number; ts: string; type: 'reply'; text: string; reply_to?: string }
  | { seq: number; ts: string; type: 'approval_needed'; tool_name: string; description: string; how: string }
  | { seq: number; ts: string; type: 'notice'; code: 'session_silent'; text: string }
  | ClosedNotice
