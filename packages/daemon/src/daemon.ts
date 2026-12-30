/**
 * The control port: MCP for Claude Code and Codex, the Claude hooks, and the Pi extension.
 *
 * It is a different port from the one behind the tunnel, because cloudflared's requests come from 127.0.0.1
 * as well. On top of that a web page is refused by its Origin header or by its Host (DNS rebinding), and
 * everything needs the secret.
 *
 * It ends by itself when no chat has been connected for a while; the next request for a connection starts it.
 */

import { timingSafeEqual } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { ChannelGate, SharedTunnel, createTunnelFromEnv, detectLang, resolveRequestedPort } from '../../core/src/index.ts'
import type { SpawnLike, Tunnel, TunnelVerifier } from '../../core/src/index.ts'
import { checkForUpdate, installedVersion, updateHowTo, updateLine } from '../../core/src/update.ts'
import { KEY_HEADER, MARKER, controlKey, controlPort, runtimeFile } from '../../core/src/daemon-client.ts'
import { ClaudeApp } from '../../adapters/claude-code/app.ts'
import type { Input } from '../../adapters/claude-code/hooks/decide.ts'
import { CodexApp } from '../../adapters/codex-cli/src/app.ts'
import type { AgentChannel, Shared } from './agent-channel.ts'
import { hasRelayFiles, serveCall, writeRelayFiles } from './mcp.ts'
import { PiApp } from './pi.ts'
import { isAlive, parentOf } from './processes.ts'

const MAX_BODY = 16 << 20
/** Shorter than the limits of curl in hooks/run.sh. */
const HOOK_WAIT_MS = 50_000
const IDLE_MS = 30 * 60_000

export interface DaemonOptions {
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
  spawnFn?: SpawnLike
  /** Test overrides. */
  tunnel?: Tunnel
  verifyTunnel?: TunnelVerifier
  hookWaitMs?: number
  /** Ends after this long without a connected chat. */
  idleMs?: number
  /** Asked to end. `restart`: a new version should take over. */
  onStop?: (restart: boolean) => void
}

export class Daemon {
  readonly port: number
  private readonly env: NodeJS.ProcessEnv
  private readonly key: Buffer
  private readonly options: DaemonOptions
  private readonly shared: Shared
  private readonly claude: ClaudeApp
  private readonly codex: CodexApp
  private readonly pi: PiApp
  private readonly version = installedVersion() ?? '0.0.0'
  private server: Server | null = null
  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private idleTimer: ReturnType<typeof setInterval> | null = null
  /** Last time a chat was connected or used ai-talk. */
  private lastUsed = Date.now()

  constructor(options: DaemonOptions = {}) {
    const env = options.env ?? process.env
    const log = options.log ?? (() => {})
    this.options = options
    this.env = env
    this.port = controlPort(env)
    this.key = Buffer.from(controlKey(env))
    const { spawnFn } = options
    const tunnel = options.tunnel ?? createTunnelFromEnv(env, { onLog: line => log(`cloudflared: ${line}`), quickTunnel: { spawnFn }, namedTunnel: { spawnFn } })
    this.shared = {
      env,
      lang: detectLang(env.AI_TALK_LANG),
      log,
      tunnel: new SharedTunnel(tunnel),
      publicGate: new ChannelGate({ port: resolveRequestedPort(env), env, log }),
      localGate: new ChannelGate({ port: 0, env }),
      verifyTunnel: options.verifyTunnel,
      isAlive,
      parentOf,
    }
    this.claude = new ClaudeApp(this.shared, this.version)
    this.codex = new CodexApp(this.shared, this.version)
    this.pi = new PiApp(this.shared)
  }

  private get openLinks(): AgentChannel[] {
    return [...this.claude.links, ...this.codex.links, ...this.pi.links].filter(link => link.active)
  }

  /** Rejects with EADDRINUSE when another daemon runs already. */
  async start(): Promise<void> {
    // A relay that waits for the first start needs its files at once; otherwise the look for a new version can take its time.
    const relayFiles = (): Promise<unknown> => Promise.all([writeRelayFiles('claude', this.claude, this.env), writeRelayFiles('codex', this.codex, this.env)])
    const known = hasRelayFiles('claude', this.env) && hasRelayFiles('codex', this.env)
    if (!known) await relayFiles()
    const server = createServer((req, res) => void this.dispatch(req, res))
    // Waiting requests are normal here.
    server.requestTimeout = 0
    server.timeout = 0
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.port, '127.0.0.1', () => resolve())
    })
    this.mark()
    if (known) void relayFiles().catch(err => this.options.log?.(`relay files: ${err}`))
    const idleMs = this.options.idleMs ?? IDLE_MS
    this.lastUsed = Date.now()
    this.idleTimer = setInterval(() => {
      if (this.openLinks.length) this.lastUsed = Date.now()
      else if (Date.now() - this.lastUsed >= idleMs) {
        this.options.log?.('no chat is connected any more')
        this.lastUsed = Date.now()
        this.options.onStop?.(false)
      }
    }, Math.min(idleMs / 4, 30_000))
  }

  /** Tells hooks and relays without a request that a daemon runs. A crash leaves it behind; they cope with that. */
  private mark(): void {
    try {
      writeFileSync(runtimeFile(MARKER, this.env), `${process.pid}\n`, { mode: 0o600 })
    } catch (err) {
      this.options.log?.(`could not write ${MARKER}: ${err}`)
    }
  }

  private unmark(): void {
    const file = runtimeFile(MARKER, this.env)
    try {
      if (readFileSync(file, 'utf8').trim() === String(process.pid)) rmSync(file)
    } catch {}
  }

  async stop(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.unmark()
    await Promise.allSettled(this.openLinks.map(link => link.close('session_ended')))
    const { server } = this
    this.server = null
    if (!server) return
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 1_000))])
  }

  private authorized(req: IncomingMessage): boolean {
    const given = Buffer.from(String(req.headers[KEY_HEADER] ?? ''))
    return given.length === this.key.length && timingSafeEqual(given, this.key)
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const json = (status: number, value: unknown): void => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    try {
      if (req.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? '')) return json(403, { error: 'forbidden' })
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const path = url.pathname
      if (!this.authorized(req)) return json(401, { error: 'unauthorized' })
      const gone = new AbortController()
      res.on('close', () => gone.abort())

      if ((path === '/mcp/claude' || path === '/mcp/codex') && req.method === 'POST') {
        this.lastUsed = Date.now()
        return await serveCall(path === '/mcp/claude' ? this.claude : this.codex, await readBody(req), req, res, gone.signal)
      }
      if (path === '/health') {
        // Asked by whoever found no marker.
        this.mark()
        return json(200, { name: 'ai-talk', version: this.version, pid: process.pid, channels: this.openLinks.length })
      }
      if (path === '/stop' && req.method === 'POST') {
        const whenIdle = (JSON.parse((await readBody(req)) || '{}') as { whenIdle?: unknown }).whenIdle === true
        const later = whenIdle && this.openLinks.length > 0
        json(200, { later })
        if (later) this.restartWhenIdle()
        else setTimeout(() => this.options.onStop?.(false), 50)
        return
      }
      if (path.startsWith('/claude/') && req.method === 'POST') return await this.hook(path.slice(8), await readBody(req), res, gone.signal)
      if (path.startsWith('/pi/')) {
        this.lastUsed = Date.now()
        const body = req.method === 'POST' ? (JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>) : {}
        const answer = await this.pi.handle(`${req.method} ${path.slice(4)}`, url.searchParams, body, gone.signal)
        return answer === undefined ? json(404, { error: 'not found' }) : json(200, answer)
      }
      json(404, { error: 'not found' })
    } catch (err) {
      this.options.log?.(`request failed: ${err instanceof Error ? err.message : err}`)
      if (!res.headersSent) json(500, { error: 'internal error' })
      else res.end()
    }
  }

  /** Body: the project folder on the first line, then what Claude Code gave the hook. */
  private async hook(name: string, body: string, res: ServerResponse, gone: AbortSignal): Promise<void> {
    const cut = body.indexOf('\n')
    const input = JSON.parse(body.slice(cut + 1)) as Input & { cwd?: string }
    const projectDir = body.slice(0, cut).trim() || String(input.cwd ?? '')
    const sessionId = String(input.session_id ?? '')
    const send = (status: number, text = ''): void => {
      if (res.destroyed) return
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(text)
    }
    switch (name) {
      case 'guard':
        // Every command asks here; only an ai-talk tool, called next, counts as use.
        if (String(input.tool_name).includes('ai-talk')) this.lastUsed = Date.now()
        return send(200, this.claude.guard(input, projectDir))
      case 'wait': {
        const result = await this.claude.wait(sessionId, this.options.hookWaitMs ?? HOOK_WAIT_MS, gone)
        return typeof result === 'object' ? send(200, result.wake) : send(result === 'again' ? 202 : 204)
      }
      case 'ask':
        this.claude.ask(sessionId, String(input.tool_name ?? ''))
        return send(204)
      case 'end':
        await this.claude.end(sessionId)
        return send(204)
      case 'start': {
        const state = await checkForUpdate('claude', { env: this.env })
        if (!state) return send(200)
        const line = updateLine(state, 'claude', this.shared.lang)
        return send(
          200,
          JSON.stringify({
            systemMessage: line,
            hookSpecificOutput: {
              hookEventName: 'SessionStart',
              additionalContext: `ai-talk already showed the user: "${line}" Do not bring it up yourself. ${updateHowTo('claude')}`,
            },
          }),
        )
      }
      default:
        return send(404)
    }
  }

  /** An update must not cut the connections of other chats. */
  private restartWhenIdle(): void {
    this.refreshTimer ??= setInterval(() => {
      if (!this.openLinks.length) this.options.onStop?.(true)
    }, 2_000)
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new Error('request body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
