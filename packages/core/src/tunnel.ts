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

/** Feed complete lines from a stream to onLine; also emits a trailing line that already holds the URL. */
function attachLineStream(stream: NodeJS.ReadableStream | null, onLine: (line: string) => void): void {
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
    if (buf && QUICK_TUNNEL_URL_RE.test(buf)) {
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
      attachLineStream(child.stdout, scan)
      attachLineStream(child.stderr, scan)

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
