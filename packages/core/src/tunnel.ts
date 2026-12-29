/**
 * Cloudflare Quick Tunnel manager.
 *
 * Spawns `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>` and parses the
 * temporary https://<random>.trycloudflare.com URL out of its output. No Cloudflare account,
 * no Tailscale account, no config file: anyone who installs cloudflared can expose the local
 * channel port for as long as the channel is open.
 *
 * Lifecycle safety:
 *  - `stop()` kills the child (process group on POSIX, `taskkill /t /f` on Windows) and waits
 *    for it to exit, escalating to SIGKILL after a grace period.
 *  - The child runs under child-guard.mjs, which ends it when this process is killed.
 *  - A process `exit` hook kills the child if the host exits without calling stop() (no orphan
 *    cloudflared processes left behind).
 *  - `status()` / `health()` expose state for the adapter's channel_status tool.
 *
 * Testing: `spawnFn` (injectable spawner) and `commandBuilder` (replace the whole command,
 * e.g. a node script that prints a fake URL) let unit tests run without cloudflared installed.
 */

import { spawn, spawnSync } from 'node:child_process'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Tunnel, TunnelStartResult, TunnelStatus } from './types.ts'
import { ensureCloudflared } from './cloudflared.ts'
import type { CloudflaredResolution, EnsureCloudflaredOptions } from './cloudflared.ts'

/** Minimal structural view of a spawned child (matches node:child_process.ChildProcess). */
export interface ChildProcessLike {
  pid?: number
  stdin?: { end(): void } | null
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  kill(signal?: NodeJS.Signals | number): boolean
}

export interface SpawnOptionsLike {
  env?: NodeJS.ProcessEnv
  detached?: boolean
  stdio?: unknown
}

export type SpawnLike = (command: string, args: string[], options: SpawnOptionsLike) => ChildProcessLike

export class TunnelError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TunnelError'
  }
}

export interface QuickTunnelOptions {
  /**
   * Explicit cloudflared binary name or path. When omitted, the binary is resolved automatically:
   * CLOUDFLARED_PATH → PATH → user-local cache → download from GitHub Releases (see cloudflared.ts).
   */
  binary?: string
  /** Extra args appended after `--url http://127.0.0.1:<port>`. */
  extraArgs?: string[]
  /** How long to wait for the trycloudflare.com URL. Default 30_000 ms. */
  urlTimeoutMs?: number
  /** Grace period between SIGTERM and SIGKILL on stop(). Default 3_000 ms. */
  stopGraceMs?: number
  /** Injectable spawner (tests). */
  spawnFn?: SpawnLike
  /** Replace the command line entirely (tests / mock cloudflared). */
  commandBuilder?: (port: number) => { command: string; args: string[] }
  /** Download cloudflared automatically when it is missing. Default true. */
  autoInstall?: boolean
  /** Injectable installer (defaults to ensureCloudflared). */
  installer?: (options: EnsureCloudflaredOptions) => Promise<CloudflaredResolution | null>
  env?: NodeJS.ProcessEnv
  onLog?: (line: string) => void
  platform?: NodeJS.Platform
}

export const QUICK_TUNNEL_URL_RE = /https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com\b/i

export function quickTunnelArgs(port: number, extra: string[] = []): string[] {
  return ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`, ...extra]
}

/** The runtime for child-guard.mjs. A host packed into its own executable cannot run scripts itself. */
function scriptRuntime(): string {
  return /^(node|bun)(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : 'bun'
}

const defaultSpawn: SpawnLike = (command, args, options) => {
  // The guard ends the command when this process dies without cleaning up; stdin is its life line.
  const child = spawn(scriptRuntime(), [fileURLToPath(new URL('./child-guard.mjs', import.meta.url)), command, ...args], {
    env: options.env,
    detached: options.detached === true,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  return child as unknown as ChildProcessLike
}

function describeSpawnError(err: unknown, command: string): string {
  const e = err as NodeJS.ErrnoException
  if (e && (e.code === 'ENOENT' || e.code === 'EACCES')) {
    return (
      `cloudflared was not found ("${command}"). Install Cloudflare's cloudflared ` +
      `(https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), ` +
      `then try again — or use local mode to keep the channel on this PC only.`
    )
  }
  return `Could not start "${command}": ${e?.message ?? String(err)}`
}

/** Feed complete lines from a stream to onLine; `flushPartial` emits a trailing line that is already complete. */
function attachLineStream(
  stream: NodeJS.ReadableStream | null,
  onLine: (line: string) => void,
  flushPartial?: (buf: string) => boolean,
): void {
  if (!stream) return
  let buf = ''
  stream.on('data', (chunk: Buffer | string) => {
    buf += chunk.toString()
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (line.trim()) onLine(line)
    }
    // A URL line may arrive without a trailing newline yet.
    if (buf && flushPartial?.(buf)) {
      onLine(buf)
      buf = ''
    }
  })
  stream.on('error', () => {})
}

export class QuickTunnel implements Tunnel {
  readonly kind = 'quick-tunnel'

  private readonly explicitBinary: string | null
  private readonly extraArgs: string[]
  private readonly urlTimeoutMs: number
  private readonly stopGraceMs: number
  private readonly spawnFn: SpawnLike
  private readonly commandBuilder: ((port: number) => { command: string; args: string[] }) | null
  private readonly autoInstall: boolean
  private readonly installer: (options: EnsureCloudflaredOptions) => Promise<CloudflaredResolution | null>
  private readonly env: NodeJS.ProcessEnv
  private readonly onLog: ((line: string) => void) | null
  private readonly platform: NodeJS.Platform

  private child: ChildProcessLike | null = null
  private state: 'stopped' | 'starting' | 'running' | 'failed' = 'stopped'
  private url: string | null = null
  private startedAt: string | null = null
  private lastError: string | null = null
  private stopping = false
  private cancelStart: ((err: Error) => void) | null = null
  private onChildExit: (() => void) | null = null
  private exitHook: (() => void) | null = null
  private tail: string[] = []
  /** Bumped by start() and stop(), so a start that is still resolving cloudflared notices a stop. */
  private generation = 0

  constructor(options: QuickTunnelOptions = {}) {
    this.explicitBinary = options.binary ?? null
    this.extraArgs = options.extraArgs ?? []
    this.urlTimeoutMs = options.urlTimeoutMs ?? 30_000
    this.stopGraceMs = options.stopGraceMs ?? 3_000
    this.spawnFn = options.spawnFn ?? defaultSpawn
    this.commandBuilder = options.commandBuilder ?? null
    this.autoInstall = options.autoInstall ?? true
    this.installer = options.installer ?? ensureCloudflared
    this.env = options.env ?? process.env
    this.onLog = options.onLog ?? null
    this.platform = options.platform ?? process.platform
  }

  status(): TunnelStatus {
    return {
      kind: this.kind,
      state: this.state,
      url: this.url,
      pid: this.child?.pid ?? null,
      startedAt: this.startedAt,
      error: this.lastError,
      healthy: this.state === 'running' && !!this.url && !!this.child,
    }
  }

  health(): boolean {
    return this.status().healthy
  }

  async start(port: number): Promise<TunnelStartResult> {
    if (this.state === 'running' && this.url && this.child) return { url: this.url, kind: this.kind }
    if (this.state === 'starting') throw new TunnelError('Quick Tunnel is already starting')

    const generation = ++this.generation
    this.stopping = false
    this.lastError = null
    this.url = null
    this.tail = []
    this.startedAt = new Date().toISOString()
    this.state = 'starting'

    let built: { command: string; args: string[] } | null
    if (this.commandBuilder) {
      built = this.commandBuilder(port)
    } else if (this.explicitBinary) {
      built = { command: this.explicitBinary, args: quickTunnelArgs(port, this.extraArgs) }
    } else {
      built = await this.resolveCommand(port)
    }
    if (generation !== this.generation) throw new TunnelError('Quick Tunnel was stopped before it became ready')
    if (!built) return Promise.reject(new TunnelError(this.lastError ?? 'cloudflared could not be resolved'))
    const detached = this.platform !== 'win32'

    let child: ChildProcessLike
    try {
      child = this.spawnFn(built.command, built.args, { env: this.env, detached, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      this.state = 'failed'
      this.lastError = describeSpawnError(err, built.command)
      throw new TunnelError(this.lastError)
    }
    if (!child) {
      this.state = 'failed'
      this.lastError = `Could not start "${built.command}": the spawner returned nothing.`
      throw new TunnelError(this.lastError)
    }

    this.child = child
    this.installExitHook()

    return await new Promise<TunnelStartResult>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (err: Error | null): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        timer = null
        this.cancelStart = null
        if (err) reject(err)
        else resolve({ url: this.url as string, kind: this.kind })
      }
      this.cancelStart = finish

      const scan = (chunk: string): void => {
        for (const line of chunk.split(/\r?\n/)) {
          const t = line.trim()
          if (!t) continue
          this.onLog?.(t)
          this.tail.push(t.slice(0, 240))
          if (this.tail.length > 20) this.tail.shift()
          if (this.url) continue
          const m = t.match(QUICK_TUNNEL_URL_RE)
          if (m) {
            this.url = m[0]
            this.state = 'running'
            finish(null)
          }
        }
      }
      attachLineStream(child.stdout, scan, buf => QUICK_TUNNEL_URL_RE.test(buf))
      attachLineStream(child.stderr, scan, buf => QUICK_TUNNEL_URL_RE.test(buf))

      timer = setTimeout(() => {
        if (this.state !== 'starting') return
        const detail = this.tail.length ? `\nLast output:\n${this.tail.join('\n')}` : ''
        this.lastError = `cloudflared did not print a https://*.trycloudflare.com URL within ${this.urlTimeoutMs} ms${detail}`
        this.state = 'failed'
        const c = this.child
        this.child = null
        this.uninstallExitHook()
        if (c) this.sendSignal(c, c.pid, 'SIGKILL')
        finish(new TunnelError(this.lastError))
      }, this.urlTimeoutMs)

      child.on('error', (err: Error) => {
        this.lastError = describeSpawnError(err, built.command)
        if (this.state === 'starting') {
          this.state = 'failed'
          this.child = null
          this.uninstallExitHook()
          finish(new TunnelError(this.lastError))
        }
      })

      child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        const wasCurrent = this.child === child
        if (wasCurrent) this.child = null
        this.uninstallExitHook()
        const cb = this.onChildExit
        this.onChildExit = null
        if (this.state === 'starting') {
          const detail = this.tail.length ? `\nLast output:\n${this.tail.join('\n')}` : ''
          this.lastError = `cloudflared exited before the tunnel was ready (code ${code ?? 'null'}, signal ${signal ?? 'null'})${detail}`
          this.state = 'failed'
          finish(new TunnelError(this.lastError))
        } else if (this.state === 'running' && wasCurrent) {
          this.lastError = `cloudflared exited unexpectedly (code ${code ?? 'null'}, signal ${signal ?? 'null'})`
          this.state = 'failed'
          this.url = null
        }
        cb?.()
      })
    })
  }

  /** Resolve cloudflared (installing it when missing). */
  private async resolveCommand(port: number): Promise<{ command: string; args: string[] } | null> {
    let command: string
    try {
      const ensured = await this.installer({ autoInstall: this.autoInstall, env: this.env, log: this.onLog ?? undefined })
      command = ensured ? ensured.path : this.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    } catch (err) {
      this.state = 'failed'
      this.lastError = err instanceof Error ? err.message : String(err)
      return null
    }
    return { command, args: quickTunnelArgs(port, this.extraArgs) }
  }

  /** Stop the tunnel and wait for cloudflared to exit. Safe to call more than once. */
  async stop(): Promise<void> {
    this.generation++
    this.stopping = true
    const child = this.child
    const cancel = this.cancelStart
    this.state = 'stopped'
    this.url = null
    this.lastError = null
    if (cancel) {
      this.cancelStart = null
      cancel(new TunnelError('Quick Tunnel was stopped before it became ready'))
    }
    if (!child || this.child !== child) {
      this.uninstallExitHook()
      return
    }
    await this.terminate(child)
    this.stopping = false
  }

  private async terminate(child: ChildProcessLike): Promise<void> {
    const done = new Promise<void>(resolve => {
      this.onChildExit = resolve
    })
    const waitFor = (ms: number): Promise<boolean> =>
      new Promise<boolean>(resolve => {
        let settled = false
        const t = setTimeout(() => {
          if (settled) return
          settled = true
          resolve(false)
        }, ms)
        void done.then(() => {
          if (settled) return
          settled = true
          clearTimeout(t)
          resolve(true)
        })
      })

    this.sendSignal(child, child.pid, 'SIGTERM')
    const gentle = await waitFor(this.stopGraceMs)
    if (!gentle && this.child === child) {
      this.sendSignal(child, child.pid, 'SIGKILL')
      await waitFor(500)
    }
    if (this.child === child) this.child = null
    this.onChildExit = null
    this.uninstallExitHook()
  }

  private sendSignal(child: ChildProcessLike, pid: number | undefined, sig: NodeJS.Signals): void {
    if (this.platform === 'win32') {
      if (pid) {
        try {
          spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
        } catch {}
      }
      try {
        child.kill(sig)
      } catch {}
      return
    }
    // POSIX: the child was spawned detached, so it leads its own process group (pid == pgid).
    if (pid) {
      try {
        process.kill(-pid, sig)
        return
      } catch {}
    }
    try {
      child.kill(sig)
    } catch {}
  }

  private installExitHook(): void {
    if (this.exitHook) return
    this.exitHook = () => {
      const c = this.child
      if (!c) return
      const pid = c.pid
      if (this.platform === 'win32') {
        if (pid) {
          try {
            spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
          } catch {}
        }
        return
      }
      try {
        if (pid) process.kill(-pid, 'SIGKILL')
      } catch {}
      try {
        c.kill('SIGKILL')
      } catch {}
    }
    process.once('exit', this.exitHook)
  }

  private uninstallExitHook(): void {
    if (!this.exitHook) return
    process.removeListener('exit', this.exitHook)
    this.exitHook = null
  }
}

// ── Cloudflare Named Tunnel ─────────────────────────────────────────────────────────────────────

/** Local port the Named Tunnel Public Hostname is expected to point at (http://127.0.0.1:43100). */
export const NAMED_TUNNEL_DEFAULT_PORT = 43100

/** Replace every occurrence of a secret (and its URL-encoded form) before text is logged or stored. */
export function maskSecret(text: string, secret: string): string {
  const s = secret.trim()
  if (s.length < 4) return text
  const variants = new Set<string>([s])
  try {
    variants.add(encodeURIComponent(s))
  } catch {}
  let out = text
  for (const v of variants) {
    if (v.length >= 4) out = out.split(v).join('***')
  }
  return out
}

/** Public URL of a Named Tunnel: https://host[/path], trimmed and without a trailing slash. '' when invalid. */
export function normalizePublicUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:' || !url.hostname) return ''
    return trimmed
  } catch {
    return ''
  }
}

export interface NamedTunnelEnvConfig {
  token: string
  publicUrl: string
}

export interface TunnelConfigProblem {
  /** Which environment variable is missing or wrong. */
  variable: 'AI_TALK_TUNNEL_TOKEN' | 'AI_TALK_PUBLIC_URL'
  /** Plain explanation; never contains the token value. */
  message: string
}

/**
 * Partial or invalid Named Tunnel configuration. Both variables unset = Quick Tunnel (no problem).
 * One set without the other, or an AI_TALK_PUBLIC_URL that is not an https:// address, is a config
 * error rather than a silent fallback to Quick Tunnel. Messages never include the token value.
 */
export function tunnelConfigProblem(env: NodeJS.ProcessEnv = process.env): TunnelConfigProblem | null {
  const token = (env.AI_TALK_TUNNEL_TOKEN ?? '').trim()
  const rawUrl = (env.AI_TALK_PUBLIC_URL ?? '').trim()
  if (!token && !rawUrl) return null
  if (token && !rawUrl) {
    return {
      variable: 'AI_TALK_PUBLIC_URL',
      message:
        'AI_TALK_PUBLIC_URL is missing while AI_TALK_TUNNEL_TOKEN is set. Set both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL (https://...) for a Named Tunnel, or clear both to use the Quick Tunnel.',
    }
  }
  if (!token && rawUrl) {
    return {
      variable: 'AI_TALK_TUNNEL_TOKEN',
      message:
        'AI_TALK_TUNNEL_TOKEN is missing while AI_TALK_PUBLIC_URL is set. Set both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL (https://...) for a Named Tunnel, or clear both to use the Quick Tunnel.',
    }
  }
  if (!normalizePublicUrl(rawUrl)) {
    return {
      variable: 'AI_TALK_PUBLIC_URL',
      message: `AI_TALK_PUBLIC_URL is not a valid https:// address (got "${rawUrl}"). Fix it, or clear both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL to use the Quick Tunnel.`,
    }
  }
  if (token.length < 4) {
    return {
      variable: 'AI_TALK_TUNNEL_TOKEN',
      message: 'AI_TALK_TUNNEL_TOKEN is too short to be a Cloudflare tunnel token. Check the value, or clear both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL to use the Quick Tunnel.',
    }
  }
  return null
}

/** Named Tunnel is used only when BOTH AI_TALK_TUNNEL_TOKEN and a valid https AI_TALK_PUBLIC_URL are set. */
export function namedTunnelConfig(env: NodeJS.ProcessEnv = process.env): NamedTunnelEnvConfig | null {
  if (tunnelConfigProblem(env)) return null
  const token = (env.AI_TALK_TUNNEL_TOKEN ?? '').trim()
  const publicUrl = normalizePublicUrl(env.AI_TALK_PUBLIC_URL)
  if (!token || !publicUrl) return null
  return { token, publicUrl }
}

export function isNamedTunnelConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return namedTunnelConfig(env) !== null
}

/** `cloudflared tunnel --no-autoupdate run --token <token>` (same binary resolution and guards as QuickTunnel). */
export function namedTunnelArgs(token: string, extra: string[] = []): string[] {
  return ['tunnel', '--no-autoupdate', 'run', '--token', token, ...extra]
}

export interface NamedTunnelOptions {
  /** Tunnel token from the Cloudflare dashboard (AI_TALK_TUNNEL_TOKEN). Never logged. */
  token: string
  /** Public hostname configured for the tunnel (AI_TALK_PUBLIC_URL), e.g. https://talk.example.com */
  publicUrl: string
  /** Explicit cloudflared binary name or path; resolved automatically when omitted. */
  binary?: string
  /** Extra args appended after `--token <token>`. */
  extraArgs?: string[]
  /** Grace period between SIGTERM and SIGKILL on stop(). Default 3_000 ms. */
  stopGraceMs?: number
  /** Injectable spawner (tests). */
  spawnFn?: SpawnLike
  /** Replace the command line entirely (tests / mock cloudflared). */
  commandBuilder?: (port: number) => { command: string; args: string[] }
  /** Download cloudflared automatically when it is missing. Default true. */
  autoInstall?: boolean
  /** Injectable installer (defaults to ensureCloudflared). */
  installer?: (options: EnsureCloudflaredOptions) => Promise<CloudflaredResolution | null>
  env?: NodeJS.ProcessEnv
  onLog?: (line: string) => void
  platform?: NodeJS.Platform
}

/**
 * Cloudflare Named Tunnel manager.
 *
 * Runs `cloudflared tunnel --no-autoupdate run --token <token>` for a tunnel that is already
 * configured in the Cloudflare dashboard (Public Hostname → http://127.0.0.1:43100). The public
 * URL is fixed (AI_TALK_PUBLIC_URL); cloudflared does not print it, so start() resolves once the
 * process is spawned and the channel's verifier probes the public address for our own marker.
 *
 * The token is a secret: every log line, tail entry, error message and status error goes through
 * maskSecret() so it can never appear in logs, errors, or returned messages.
 */
export class NamedTunnel implements Tunnel {
  readonly kind = 'named-tunnel'

  private readonly token: string
  private readonly publicUrl: string
  private readonly explicitBinary: string | null
  private readonly extraArgs: string[]
  private readonly stopGraceMs: number
  private readonly spawnFn: SpawnLike
  private readonly commandBuilder: ((port: number) => { command: string; args: string[] }) | null
  private readonly autoInstall: boolean
  private readonly installer: (options: EnsureCloudflaredOptions) => Promise<CloudflaredResolution | null>
  private readonly env: NodeJS.ProcessEnv
  private readonly onLog: ((line: string) => void) | null
  private readonly platform: NodeJS.Platform

  private child: ChildProcessLike | null = null
  private state: 'stopped' | 'starting' | 'running' | 'failed' = 'stopped'
  private url: string | null = null
  private startedAt: string | null = null
  private lastError: string | null = null
  private onChildExit: (() => void) | null = null
  private exitHook: (() => void) | null = null
  private tail: string[] = []
  /** Bumped by start() and stop(), so a start that is still resolving cloudflared notices a stop. */
  private generation = 0

  constructor(options: NamedTunnelOptions) {
    this.token = (options.token ?? '').trim()
    if (this.token.length < 4) throw new TunnelError('Named Tunnel requires AI_TALK_TUNNEL_TOKEN (the tunnel token from Cloudflare).')
    this.publicUrl = normalizePublicUrl(options.publicUrl)
    if (!this.publicUrl) throw new TunnelError('Named Tunnel requires AI_TALK_PUBLIC_URL to be an https:// address.')
    this.explicitBinary = options.binary ?? null
    this.extraArgs = options.extraArgs ?? []
    this.stopGraceMs = options.stopGraceMs ?? 3_000
    this.spawnFn = options.spawnFn ?? defaultSpawn
    this.commandBuilder = options.commandBuilder ?? null
    this.autoInstall = options.autoInstall ?? true
    this.installer = options.installer ?? ensureCloudflared
    this.env = options.env ?? process.env
    this.onLog = options.onLog ?? null
    this.platform = options.platform ?? process.platform
  }

  /** Remove the tunnel token from any text that could reach a log, error or tool result. */
  private safe(text: string): string {
    return maskSecret(text, this.token)
  }

  status(): TunnelStatus {
    return {
      kind: this.kind,
      state: this.state,
      url: this.url,
      pid: this.child?.pid ?? null,
      startedAt: this.startedAt,
      error: this.lastError !== null ? this.safe(this.lastError) : null,
      healthy: this.state === 'running' && !!this.url && !!this.child,
    }
  }

  health(): boolean {
    return this.status().healthy
  }

  async start(port: number): Promise<TunnelStartResult> {
    if (this.state === 'running' && this.url && this.child) return { url: this.url, kind: this.kind }
    if (this.state === 'starting') throw new TunnelError('Named Tunnel is already starting')

    const generation = ++this.generation
    this.lastError = null
    this.url = null
    this.tail = []
    this.startedAt = new Date().toISOString()
    this.state = 'starting'

    let built: { command: string; args: string[] } | null
    if (this.commandBuilder) {
      built = this.commandBuilder(port)
    } else if (this.explicitBinary) {
      built = { command: this.explicitBinary, args: namedTunnelArgs(this.token, this.extraArgs) }
    } else {
      built = await this.resolveCommand(port)
    }
    if (generation !== this.generation) throw new TunnelError('Named Tunnel was stopped before it became ready')
    if (!built) return Promise.reject(new TunnelError(this.safe(this.lastError ?? 'cloudflared could not be resolved')))
    const detached = this.platform !== 'win32'

    let child: ChildProcessLike
    try {
      child = this.spawnFn(built.command, built.args, { env: this.env, detached, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      this.state = 'failed'
      this.lastError = this.safe(describeSpawnError(err, built.command))
      throw new TunnelError(this.lastError)
    }
    if (!child) {
      this.state = 'failed'
      this.lastError = `Could not start "${built.command}": the spawner returned nothing.`
      throw new TunnelError(this.lastError)
    }

    this.child = child
    this.installExitHook()

    const scan = (line: string): void => {
      const clean = this.safe(line)
      this.onLog?.(clean)
      this.tail.push(clean.slice(0, 240))
      if (this.tail.length > 20) this.tail.shift()
    }
    attachLineStream(child.stdout, scan)
    attachLineStream(child.stderr, scan)

    // cloudflared does not print the public hostname for a token-run tunnel: the address is fixed.
    this.state = 'running'
    this.url = this.publicUrl

    child.on('error', (err: Error) => {
      if (this.child !== child) return
      this.child = null
      this.uninstallExitHook()
      this.lastError = this.safe(describeSpawnError(err, built.command))
      this.state = 'failed'
      this.url = null
    })

    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      const wasCurrent = this.child === child
      if (wasCurrent) this.child = null
      this.uninstallExitHook()
      if (wasCurrent && this.state === 'running') {
        const detail = this.tail.length ? `\nLast output:\n${this.tail.join('\n')}` : ''
        this.lastError = this.safe(`cloudflared exited unexpectedly (code ${code ?? 'null'}, signal ${signal ?? 'null'})${detail}`)
        this.state = 'failed'
        this.url = null
      }
    })

    return { url: this.publicUrl, kind: this.kind }
  }

  /** Resolve cloudflared (installing it when missing). */
  private async resolveCommand(port: number): Promise<{ command: string; args: string[] } | null> {
    let command: string
    try {
      const log = this.onLog ? (line: string): void => this.onLog?.(this.safe(line)) : undefined
      const ensured = await this.installer({ autoInstall: this.autoInstall, env: this.env, log })
      command = ensured ? ensured.path : this.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    } catch (err) {
      this.state = 'failed'
      this.lastError = this.safe(err instanceof Error ? err.message : String(err))
      return null
    }
    return { command, args: namedTunnelArgs(this.token, this.extraArgs) }
  }

  /** Stop the tunnel and wait for cloudflared to exit. Safe to call more than once. */
  async stop(): Promise<void> {
    this.generation++
    const child = this.child
    this.state = 'stopped'
    this.url = null
    this.lastError = null
    if (!child || this.child !== child) {
      this.uninstallExitHook()
      return
    }
    await this.terminate(child)
  }

  private async terminate(child: ChildProcessLike): Promise<void> {
    const done = new Promise<void>(resolve => {
      this.onChildExit = resolve
    })
    const waitFor = (ms: number): Promise<boolean> =>
      new Promise<boolean>(resolve => {
        let settled = false
        const t = setTimeout(() => {
          if (settled) return
          settled = true
          resolve(false)
        }, ms)
        void done.then(() => {
          if (settled) return
          settled = true
          clearTimeout(t)
          resolve(true)
        })
      })

    this.sendSignal(child, child.pid, 'SIGTERM')
    const gentle = await waitFor(this.stopGraceMs)
    if (!gentle && this.child === child) {
      this.sendSignal(child, child.pid, 'SIGKILL')
      await waitFor(500)
    }
    if (this.child === child) this.child = null
    this.onChildExit = null
    this.uninstallExitHook()
  }

  private sendSignal(child: ChildProcessLike, pid: number | undefined, sig: NodeJS.Signals): void {
    if (this.platform === 'win32') {
      if (pid) {
        try {
          spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
        } catch {}
      }
      try {
        child.kill(sig)
      } catch {}
      return
    }
    if (pid) {
      try {
        process.kill(-pid, sig)
        return
      } catch {}
    }
    try {
      child.kill(sig)
    } catch {}
  }

  private installExitHook(): void {
    if (this.exitHook) return
    this.exitHook = () => {
      const c = this.child
      if (!c) return
      const pid = c.pid
      if (this.platform === 'win32') {
        if (pid) {
          try {
            spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
          } catch {}
        }
        return
      }
      try {
        if (pid) process.kill(-pid, 'SIGKILL')
      } catch {}
      try {
        c.kill('SIGKILL')
      } catch {}
    }
    process.once('exit', this.exitHook)
  }

  private uninstallExitHook(): void {
    if (!this.exitHook) return
    process.removeListener('exit', this.exitHook)
    this.exitHook = null
  }
}

// ── selection from the environment ──────────────────────────────────────────────────────────────

/** A tunnel that cannot start because AI_TALK_TUNNEL_TOKEN / AI_TALK_PUBLIC_URL are partial or invalid. */
export class MisconfiguredTunnel implements Tunnel {
  readonly kind = 'misconfigured-tunnel'
  private readonly problem: TunnelConfigProblem

  constructor(problem: TunnelConfigProblem) {
    this.problem = problem
  }

  start(_port: number): Promise<TunnelStartResult> {
    return Promise.reject(new TunnelError(this.problem.message))
  }

  stop(): void {}

  status(): TunnelStatus {
    return {
      kind: this.kind,
      state: 'failed',
      url: null,
      pid: null,
      startedAt: null,
      error: this.problem.message,
      healthy: false,
    }
  }
}

export interface CreateTunnelOptions {
  binary?: string
  onLog?: (line: string) => void
  extraArgs?: string[]
  /** Test overrides for the chosen tunnel. */
  quickTunnel?: Partial<QuickTunnelOptions>
  namedTunnel?: Partial<NamedTunnelOptions>
}

/**
 * Named Tunnel when both AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL (https://) are set;
 * Cloudflare Quick Tunnel otherwise (the default).
 */
export function createTunnelFromEnv(env: NodeJS.ProcessEnv = process.env, options: CreateTunnelOptions = {}): Tunnel {
  const problem = tunnelConfigProblem(env)
  if (problem) return new MisconfiguredTunnel(problem)
  const named = namedTunnelConfig(env)
  const binary = options.binary ?? (env.AI_TALK_CLOUDFLARED_BINARY || undefined)
  if (named) {
    return new NamedTunnel({
      token: named.token,
      publicUrl: named.publicUrl,
      binary,
      extraArgs: options.extraArgs,
      onLog: options.onLog,
      ...options.namedTunnel,
    })
  }
  return new QuickTunnel({
    binary,
    extraArgs: options.extraArgs,
    onLog: options.onLog,
    ...options.quickTunnel,
  })
}

/**
 * Local port the HTTP server should listen on: AI_TALK_PORT when it is set, otherwise 43100 for a
 * Named Tunnel (its Cloudflare Public Hostname points at http://127.0.0.1:43100) and 0 (any free
 * port) for a Quick Tunnel.
 */
export function resolveRequestedPort(env: NodeJS.ProcessEnv = process.env, requested?: string | number): number {
  const raw = requested ?? env.AI_TALK_PORT
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
  }
  return namedTunnelConfig(env) ? NAMED_TUNNEL_DEFAULT_PORT : 0
}
