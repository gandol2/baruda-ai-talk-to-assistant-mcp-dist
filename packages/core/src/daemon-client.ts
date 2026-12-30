/**
 * How everything on this PC reaches the shared daemon (packages/daemon): one resident process that holds
 * the channels of every Claude Code, Codex and Pi session.
 *
 * Runs under Node and Bun with built-ins only. The control port is loopback only and never tunnelled;
 * requests carry a secret from a file only this user can read.
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultAiTalkHome } from './cloudflared.ts'

export const CONTROL_PORT_DEFAULT = 43110
export const KEY_HEADER = 'x-ai-talk-key'
/** Exists in runtime/ while a daemon runs; holds its process id. */
export const MARKER = 'daemon.pid'

const KEY_RE = new RegExp(`^${KEY_HEADER}: ([0-9a-f]{64})\\s*$`)
const DAEMON_MAIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'daemon', 'src', 'main.ts')

type Env = NodeJS.ProcessEnv

export function controlPort(env: Env = process.env): number {
  const port = Number(env.AI_TALK_CONTROL_PORT)
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : CONTROL_PORT_DEFAULT
}

export function runtimeFile(name: string, env: Env = process.env): string {
  return join(defaultAiTalkHome(process.platform, env), 'runtime', name)
}

/** The secret, created on first use. The file is one ready-made header line, so curl can read it as it is. */
export function controlKey(env: Env = process.env): string {
  const file = runtimeFile('control.header', env)
  const read = (): string => {
    try {
      return KEY_RE.exec(readFileSync(file, 'utf8'))?.[1] ?? ''
    } catch {
      return ''
    }
  }
  const known = read()
  if (known) return known
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const line = `${KEY_HEADER}: ${randomBytes(32).toString('hex')}\n`
  try {
    // wx: of two first starts at the same moment, one wins and both read the same key.
    writeFileSync(file, line, { mode: 0o600, flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    if (!read()) writeFileSync(file, line, { mode: 0o600 })
  }
  return read()
}

export interface DaemonRequestOptions {
  env?: Env
  signal?: AbortSignal
  timeoutMs?: number
  headers?: Record<string, string>
}

export class DaemonError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'DaemonError'
    this.status = status
  }
}

/** JSON request to the daemon. node:http, not fetch: it ignores proxy settings and has no hidden time limit. */
export function daemonRequest<T>(method: string, path: string, body?: unknown, options: DaemonRequestOptions = {}): Promise<T> {
  const env = options.env ?? process.env
  return new Promise<T>((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: controlPort(env),
        method,
        path,
        agent: false,
        signal: options.signal,
        headers: {
          ...options.headers,
          [KEY_HEADER]: controlKey(env),
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        },
      },
      res => {
        const chunks: Buffer[] = []
        res.on('data', chunk => chunks.push(chunk as Buffer))
        res.on('error', reject)
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const status = res.statusCode ?? 0
          if (status < 200 || status > 299) return reject(new DaemonError(`ai-talk daemon answered ${status}`, status))
          try {
            resolve((text ? JSON.parse(text) : {}) as T)
          } catch {
            reject(new DaemonError('ai-talk daemon sent an unreadable answer', status))
          }
        })
      },
    )
    if (options.timeoutMs) req.setTimeout(options.timeoutMs, () => req.destroy(new Error('ai-talk daemon did not answer in time')))
    req.on('error', reject)
    req.end(payload)
  })
}

export interface DaemonHealth {
  name: 'ai-talk'
  version: string
  pid: number
  channels: number
}

/** null when nothing answers. Throws when the port belongs to another program or another user's daemon. */
export async function daemonHealth(env: Env = process.env): Promise<DaemonHealth | null> {
  try {
    const health = await daemonRequest<DaemonHealth>('GET', '/health', undefined, { env, timeoutMs: 3_000 })
    if (health.name === 'ai-talk') return health
  } catch (err) {
    if (!(err instanceof DaemonError)) return null
  }
  throw new Error(`Port ${controlPort(env)} on this PC is used by another program. Set AI_TALK_CONTROL_PORT to a free port.`)
}

/** Pi runs under Node, so Bun has to be found. */
function bunCommand(env: Env): string {
  if (/^bun(\.exe)?$/i.test(basename(process.execPath))) return process.execPath
  const name = process.platform === 'win32' ? 'bun.exe' : 'bun'
  const dirs = [...(env.PATH ?? env.Path ?? '').split(delimiter), join(env.BUN_INSTALL || join(homedir(), '.bun'), 'bin')]
  for (const dir of dirs) if (dir && existsSync(join(dir, name))) return join(dir, name)
  return 'bun'
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Windows: an agent may end everything it started together with itself (Codex does, with a job object), and
 * the daemon serves the other chats too. The system's own service (WMI) starts it outside of the agent.
 */
const WMI_START = `
$v = Get-ChildItem env: | Where-Object { $_.Name -notlike 'AI_TALK_START_*' } | ForEach-Object { $_.Name + '=' + $_.Value }
$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ CreateFlags = [uint32]8; ShowWindow = [uint16]0; EnvironmentVariables = [string[]]@($v) }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:AI_TALK_START_COMMAND; CurrentDirectory = $env:AI_TALK_START_FOLDER; ProcessStartupInformation = $s } -ErrorAction Stop
exit $r.ReturnValue`

function startOutside(command: string, args: string[], cwd: string, env: Env): Promise<boolean> {
  const line = [command, ...args].map(part => `"${part}"`).join(' ')
  // Windows PowerShell cannot use the modules of PowerShell 7, whose folder a chat started from there hands on.
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'))
  return new Promise(resolve => {
    const child = spawn(join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WMI_START], {
      env: { ...own, AI_TALK_START_COMMAND: line, AI_TALK_START_FOLDER: cwd },
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10_000,
    })
    child.on('error', () => resolve(false))
    child.on('close', code => resolve(code === 0))
  })
}

/** Starts the daemon when it is not running, and waits until it answers. Safe to call from many sessions at once. */
export async function ensureDaemon(options: { env?: Env; timeoutMs?: number } = {}): Promise<void> {
  const env = options.env ?? process.env
  if (await daemonHealth(env)) return
  const home = defaultAiTalkHome(process.platform, env)
  controlKey(env)
  // Losing the race for the port is fine: that process ends and the winner answers below.
  // cwd is not app/: a process standing there would block updates on Windows.
  const command = bunCommand(env)
  const args = ['--no-env-file', '--smol', DAEMON_MAIN]
  let failed: Error | null = null
  if (process.platform !== 'win32' || !(await startOutside(command, args, home, env))) {
    const child = spawn(command, args, { cwd: home, env, detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', err => {
      failed = err
    })
    child.unref()
  }
  const deadline = Date.now() + (options.timeoutMs ?? 15_000)
  while (Date.now() < deadline) {
    if (failed) throw new Error(`Bun could not be started (${(failed as Error).message}). Install it from https://bun.sh.`)
    if (await daemonHealth(env)) return
    await pause(100)
  }
  throw new Error('The ai-talk background program did not start.')
}

/** Asks a running daemon to close every channel and end. */
export async function stopDaemon(options: { env?: Env } = {}): Promise<boolean> {
  const env = options.env ?? process.env
  if (!(await daemonHealth(env))) return false
  await daemonRequest('POST', '/stop', {}, { env, timeoutMs: 10_000 }).catch(() => {})
  for (let i = 0; i < 100; i++) {
    if (!(await daemonHealth(env))) return true
    await pause(100)
  }
  throw new Error('The ai-talk background program did not stop.')
}
