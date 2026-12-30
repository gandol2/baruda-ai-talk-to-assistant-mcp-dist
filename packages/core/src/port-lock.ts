/**
 * Lazy local-port binding with a PID lock file and safe orphan auto-cleanup.
 *
 * The MCP server no longer binds its local HTTP port at startup: the port is bound only when
 * `channel_on` runs, so extra sessions that never connect a remote assistant cannot collide on the
 * shared Named Tunnel port (43100). While bound, a small runtime record is kept in
 * `<ai-talk home>/runtime/port-<port>.json` (dir 0700, file 0600):
 *
 *   { pid, parentPid, port, sessionId, sessionName, agent, startedAt }
 *
 * It never contains a secret or token. When `channel_on` hits EADDRINUSE on that port:
 *  - a live record whose parentPid is still alive belongs to another active chat session →
 *    NOTHING is killed; a structured `port_in_use` failure names that session.
 *  - a live record whose parentPid is gone (force-closed terminal, e.g. Codex CLI killed with the
 *    window) is a verified orphan → it is terminated (SIGTERM → brief wait → SIGKILL; on Windows
 *    `taskkill /T /F /PID`), the stale lock is removed, the port release is awaited briefly and
 *    binding is retried once.
 *  - no record, a dead holder, or a command line that does not look like an ai-talk/bun/node
 *    process → nothing is killed; a structured `port_in_use` failure says the port is in use.
 *
 * The process checks (`isAlive`, `readCommandLine`, `terminate`, `sleep`) are injectable so unit
 * tests run deterministically on any OS without killing real processes.
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultAiTalkHome } from './cloudflared.ts'
import type { Channel, OpenChannelResult, PortInUseInfo } from './channel.ts'

/** Content of `<ai-talk home>/runtime/port-<port>.json`. No secret is ever stored here. */
export interface PortLockRecord {
  pid: number
  parentPid: number
  port: number
  sessionId: string
  sessionName: string
  agent: string
  startedAt: string
}

export interface PortLockOptions {
  platform?: NodeJS.Platform | string
  env?: NodeJS.ProcessEnv
  /** Is this PID alive? Default: `process.kill(pid, 0)`. Tests replace it. */
  isAlive?: (pid: number) => boolean
  /** Command line of a PID, or null when it cannot be read. Default: /proc (Linux), ps (macOS), CIM (Windows). */
  readCommandLine?: (pid: number) => string | null
  /** Terminate a PID and wait for it to exit. Default: SIGTERM → wait → SIGKILL; taskkill on Windows. */
  terminate?: (pid: number) => Promise<void>
  /** Test hook for waiting. */
  sleep?: (ms: number) => Promise<void>
  /** How long to wait for the port to be released after an orphan was terminated. Default 200 ms. */
  releaseWaitMs?: number
  now?: () => number
  log?: (line: string) => void
}

/** The slice of ChannelHttpServer the binding needs (tests pass a fake). */
export interface ChannelPortServer {
  /** Bound port, or 0 while not listening. */
  readonly port: number
  /** True while the HTTP server is listening. */
  readonly isBound: boolean
  /** Port requested at construction (0 = pick any free port). */
  readonly requestedPort: number
  start(): Promise<{ host: string; port: number }>
  stop(): Promise<void>
}

export type PortInUseFailure = Extract<OpenChannelResult, { ok: false }>

export type PortBindResult =
  | { ok: true; port: number; cleanedOrphanPid?: number }
  | { ok: false; info: PortInUseInfo; failure: PortInUseFailure }

export interface LazyPortBinding {
  /** Bind now if not yet bound (idempotent). Concurrent calls share one attempt. */
  ensure(): Promise<PortBindResult>
  /** Stop the HTTP server and remove our own lock record. Safe to call repeatedly. */
  release(): Promise<void>
  readonly isBound: boolean
  readonly port: number
}

/** A command line that looks like an ai-talk host process (bun / node running ai-talk). */
const AI_TALK_CMDLINE_RE = /ai-talk|bun|node/i

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** `<ai-talk home>/runtime` — 0700 when created. */
export function runtimeDir(platform: NodeJS.Platform | string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultAiTalkHome(platform, env), 'runtime')
}

/** `<ai-talk home>/runtime/port-<port>.json` */
export function portLockFile(port: number, platform: NodeJS.Platform | string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return join(runtimeDir(platform, env), `port-${port}.json`)
}

export function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Best-effort command line lookup; null when it is unavailable (never blocks an orphan check). */
export function defaultReadCommandLine(pid: number, platform: NodeJS.Platform | string = process.platform): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    if (platform === 'linux') {
      const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      const line = raw.replace(/\0/g, ' ').trim()
      return line ? line : null
    }
    if (platform === 'win32') {
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', timeout: 3000, windowsHide: true },
      )
      const out = (res.stdout ?? '').trim()
      return res.status === 0 && out ? out : null
    }
    const res = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 3000 })
    const out = (res.stdout ?? '').trim()
    return res.status === 0 && out ? out : null
  } catch {
    return null
  }
}

/** SIGTERM → brief wait → SIGKILL (POSIX); `taskkill /T /F /PID` plus `process.kill` (Windows). */
export async function defaultTerminatePid(
  pid: number,
  options: { platform?: NodeJS.Platform | string; isAlive?: (pid: number) => boolean; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform
  const isAlive = options.isAlive ?? defaultIsAlive
  const sleep = options.sleep ?? defaultSleep
  if (!Number.isInteger(pid) || pid <= 0) return
  if (platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {}
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
    for (let i = 0; i < 10; i++) {
      if (!isAlive(pid)) return
      await sleep(100)
    }
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {}
  for (let i = 0; i < 15; i++) {
    if (!isAlive(pid)) return
    await sleep(100)
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
  for (let i = 0; i < 5; i++) {
    if (!isAlive(pid)) return
    await sleep(100)
  }
}

export function writePortLock(record: PortLockRecord, options: PortLockOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const dir = runtimeDir(platform, env)
  const file = portLockFile(record.port, platform, env)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {}
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {}
  return file
}

export function readPortLock(port: number, options: PortLockOptions = {}): PortLockRecord | null {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  try {
    const raw = readFileSync(portLockFile(port, platform, env), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PortLockRecord> | null
    if (!parsed || typeof parsed !== 'object') return null
    const pid = Number(parsed.pid)
    const parentPid = Number(parsed.parentPid)
    const recPort = Number(parsed.port)
    if (!Number.isInteger(pid) || pid <= 0) return null
    if (!Number.isInteger(parentPid) || parentPid < 0) return null
    if (!Number.isInteger(recPort) || recPort !== port) return null
    return {
      pid,
      parentPid,
      port: recPort,
      sessionId: String(parsed.sessionId ?? ''),
      sessionName: String(parsed.sessionName ?? ''),
      agent: String(parsed.agent ?? ''),
      startedAt: String(parsed.startedAt ?? ''),
    }
  } catch {
    return null
  }
}

/** Remove the lock file only when it belongs to `pid`. Returns true when a file was removed. */
export function removePortLock(port: number, pid: number, options: PortLockOptions = {}): boolean {
  const record = readPortLock(port, options)
  if (!record || record.pid !== pid) return false
  try {
    rmSync(portLockFile(port, options.platform ?? process.platform, options.env ?? process.env), { force: true })
    return true
  } catch {
    return false
  }
}

/** Structured `port_in_use` failure. Never contains secrets; names the active session when known. */
export function portInUseFailure(info: PortInUseInfo): PortInUseFailure {
  const active = (info.sessionName ?? '').trim()
  const holder = active
    ? `active ai-talk session "${active}" (session ${info.sessionId ?? '?'}, agent ${info.agent ?? '?'}) is using it`
    : 'the process holding it is not a verified ai-talk orphan (nothing was killed)'
  return {
    ok: false,
    stage: 'tunnel',
    cause: 'port_in_use',
    portInUse: info,
    error: `Could not open the channel — the local port ${info.port} is already in use [cause: port_in_use]. ${holder}.`,
    detail: active
      ? `Local port ${info.port} is held by another active ai-talk session "${active}" (sessionId ${info.sessionId ?? ''}, agent ${info.agent ?? ''}, its parent process is alive). Nothing was killed. Ask the user to say "disconnect my assistant" in that session or close its window, then try again.`
      : `Local port ${info.port} is held by another process. No verified orphaned ai-talk process was found for this port, so nothing was killed. Ask the user to close any earlier ai-talk process or other program using port ${info.port}, then try again.`,
  }
}

function writeOwnLock(port: number, channel: Channel, options: PortLockOptions): void {
  const log = options.log ?? (() => {})
  const s = channel.sessionInfo()
  const record: PortLockRecord = {
    pid: process.pid,
    parentPid: process.ppid,
    port,
    sessionId: s.id,
    sessionName: s.name || s.project || '',
    agent: s.agent,
    startedAt: new Date((options.now ?? Date.now)()).toISOString(),
  }
  try {
    writePortLock(record, options)
  } catch (err) {
    log(`could not write the port lock file for port ${port}: ${err instanceof Error ? err.message : err}`)
  }
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code
}

/**
 * Looks at who holds `port` and stops it when it is a verified orphan (rules at the top of this file).
 * stopped: false → another active session. null → unknown; nothing was stopped.
 */
export async function stopOrphan(port: number, options: PortLockOptions = {}): Promise<{ stopped: boolean; record: PortLockRecord } | null> {
  const log = options.log ?? (() => {})
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const sleep = options.sleep ?? defaultSleep
  const isAlive = options.isAlive ?? defaultIsAlive
  const record = port > 0 ? readPortLock(port, { platform, env }) : null
  if (!record || record.pid === process.pid || !isAlive(record.pid) || !(record.parentPid > 1)) return null

  if (isAlive(record.parentPid)) {
    log(`port ${port} is in use by active session "${record.sessionName || record.sessionId}" (pid ${record.pid}, parent ${record.parentPid} alive); not killing it`)
    return { stopped: false, record }
  }

  let cmdline: string | null
  try {
    cmdline = (options.readCommandLine ?? (pid => defaultReadCommandLine(pid, platform)))(record.pid)
  } catch {
    cmdline = null // unavailable → do not block the orphan cleanup
  }
  if (cmdline !== null && !AI_TALK_CMDLINE_RE.test(cmdline)) {
    log(`port ${port} is held by pid ${record.pid} whose command line is not an ai-talk process; leaving it alone`)
    return null
  }

  log(`cleaning up orphaned ai-talk process pid ${record.pid} on 127.0.0.1:${port} (parent ${record.parentPid} is gone)`)
  try {
    await (options.terminate ?? (pid => defaultTerminatePid(pid, { platform, isAlive, sleep })))(record.pid)
  } catch (err) {
    log(`could not terminate orphaned pid ${record.pid}: ${err instanceof Error ? err.message : err}`)
    return null
  }
  removePortLock(port, record.pid, { platform, env })
  await sleep(options.releaseWaitMs ?? 200)
  return { stopped: true, record }
}

/**
 * Bind `server` now, cleaning up a verified orphaned ai-talk process holding the port when needed.
 * Non-EADDRINUSE errors are rethrown.
 */
export async function bindChannelPort(
  server: ChannelPortServer,
  channel: Channel,
  options: PortLockOptions = {},
): Promise<PortBindResult> {
  const log = options.log ?? (() => {})
  const port = server.requestedPort

  try {
    const bound = await server.start()
    writeOwnLock(bound.port, channel, options)
    return { ok: true, port: bound.port }
  } catch (err) {
    if (errnoCode(err) !== 'EADDRINUSE') throw err
  }

  const unknown = (): PortBindResult => {
    const info: PortInUseInfo = { port }
    return { ok: false, info, failure: portInUseFailure(info) }
  }

  const holder = await stopOrphan(port, options)
  if (!holder) return unknown()
  const { record } = holder
  if (!holder.stopped) {
    const info: PortInUseInfo = {
      port,
      sessionName: record.sessionName || record.sessionId,
      sessionId: record.sessionId,
      agent: record.agent,
    }
    return { ok: false, info, failure: portInUseFailure(info) }
  }

  try {
    const bound = await server.start()
    writeOwnLock(bound.port, channel, options)
    log(`cleaned up orphaned ai-talk process pid ${record.pid}; bound 127.0.0.1:${bound.port}`)
    return { ok: true, port: bound.port, cleanedOrphanPid: record.pid }
  } catch (err) {
    if (errnoCode(err) === 'EADDRINUSE') return unknown()
    throw err
  }
}

/** Stop the server and remove our own lock record (never another process's). */
export async function releaseChannelPort(server: ChannelPortServer, options: PortLockOptions = {}): Promise<void> {
  const port = server.port > 0 ? server.port : server.requestedPort
  await server.stop()
  if (port > 0) removePortLock(port, process.pid, options)
}

export function createLazyPortBinding(
  options: { server: ChannelPortServer; channel: Channel } & PortLockOptions,
): LazyPortBinding {
  const { server, channel } = options
  let inFlight: Promise<PortBindResult> | null = null
  return {
    ensure(): Promise<PortBindResult> {
      if (server.isBound) return Promise.resolve({ ok: true, port: server.port })
      if (!inFlight) {
        inFlight = bindChannelPort(server, channel, options).finally(() => {
          inFlight = null
        })
      }
      return inFlight
    },
    async release(): Promise<void> {
      if (inFlight) await inFlight.catch(() => {})
      await releaseChannelPort(server, options)
    },
    get isBound(): boolean {
      return server.isBound
    },
    get port(): number {
      return server.port
    },
  }
}
