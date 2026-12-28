/**
 * Codex CLI session bridge — draft, wired to ai-talk-core.
 *
 * Implements the push model against `codex app-server` (JSON-RPC 2.0 over stdio JSONL, no
 * "jsonrpc" header on the wire). Protocol facts verified 2026-12-28 against the openai/codex
 * repository docs/schemas (via Context7):
 *   - initialize   { clientInfo: { name, version }, capabilities: { experimentalApi: true } } → then
 *                  notification { method: "initialized" }
 *   - thread/start { cwd?, model?, approvalPolicy?, sandbox? } → result.thread.id
 *     thread/resume { threadId, excludeTurns: true, cwd? } → result.thread.id
 *   - turn/start   { threadId, input: [{ type: "text", text }] } → result.turn.id
 *   - notifications: turn/started { threadId, turn }, item/agentMessage/delta { threadId, turnId,
 *     itemId, delta }, item/completed { threadId, turnId, item } (agentMessage item: { type:
 *     "agentMessage", id, text, phase: "commentary" | "partial_answer" | "final_answer" | null }),
 *     turn/completed { threadId, turn: { id, status: "completed" | "interrupted" | "failed",
 *     error, items } }, thread/name/updated (name field shape NOT verified — parsed defensively).
 *   - turn/interrupt { threadId, turnId }
 *
 * NOT verified against a live `codex` binary on the user's PC (see docs/setup/codex-cli.md):
 * real auth/version compatibility, the exact thread/name/updated fields, and whether a single
 * app-server process behaves the same across Codex versions. Unit tests run it against a mock
 * app-server script implementing the verified wire contract.
 */

import { spawn } from 'node:child_process'
import type { ChildProcessLike, SpawnLike } from '../../../core/src/index.ts'
import type { CodexSession } from './session.ts'

export interface CodexBridgeStatus {
  state: 'stopped' | 'starting' | 'running' | 'failed'
  pid: number | null
  threadId: string | null
  busy: boolean
  queued: number
  error: string | null
}

export interface CodexBridge {
  start(): Promise<void>
  stop(): Promise<void>
  /** Send an inbound channel message as a user turn. The agent's final text goes to onReply. */
  deliver(text: string, meta: { message_id: string }): Promise<void>
  status(): CodexBridgeStatus
}

export interface CodexAppServerBridgeOptions {
  /** Default 'codex'. */
  command?: string
  /** Default ['app-server']. */
  args?: string[]
  cwd?: string
  session?: CodexSession
  /** Resume this thread id (defaults to session.threadId). */
  threadId?: string | null
  model?: string
  approvalPolicy?: string
  sandbox?: string
  onReply: (text: string, meta: { reply_to: string }) => void
  onLog?: (line: string) => void
  spawnFn?: SpawnLike
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Request timeout for handshake/thread/turn requests. Default 30_000 ms. */
  requestTimeoutMs?: number
  stopGraceMs?: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

interface QueuedMessage {
  text: string
  messageId: string
}

const defaultSpawn: SpawnLike = (command, args, options) => {
  const child = spawn(command, args, {
    env: options.env,
    detached: options.detached === true,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  return child as unknown as ChildProcessLike
}

interface StdioChild extends ChildProcessLike {
  stdin?: { write(chunk: string): boolean; end(): void } | null
}

export class CodexAppServerBridge implements CodexBridge {
  private readonly opts: Required<Pick<CodexAppServerBridgeOptions, 'command' | 'args' | 'stopGraceMs' | 'requestTimeoutMs'>> &
    CodexAppServerBridgeOptions

  private child: StdioChild | null = null
  private state: CodexBridgeStatus['state'] = 'stopped'
  private lastError: string | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private threadId: string | null = null
  private readonly queue: QueuedMessage[] = []
  private busy = false
  private current: {
    messageId: string
    turnId: string | null
    delta: string
    itemTexts: Map<string, string>
    finalText: string
    settled: boolean
  } | null = null
  private onChildExit: (() => void) | null = null

  constructor(options: CodexAppServerBridgeOptions) {
    this.opts = {
      command: 'codex',
      args: ['app-server'],
      stopGraceMs: 3_000,
      requestTimeoutMs: 30_000,
      ...options,
    }
  }

  status(): CodexBridgeStatus {
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      threadId: this.threadId,
      busy: this.busy,
      queued: this.queue.length,
      error: this.lastError,
    }
  }

  private log(line: string): void {
    this.opts.onLog?.(line)
  }

  async start(): Promise<void> {
    if (this.state === 'running') return
    this.state = 'starting'
    this.lastError = null
    const command = this.opts.command
    const args = this.opts.args
    let child: StdioChild
    try {
      child = this.opts.spawnFn
        ? (this.opts.spawnFn(command, args, { env: this.opts.env ?? process.env, detached: (this.opts.platform ?? process.platform) !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }) as StdioChild)
        : (defaultSpawn(command, args, { env: this.opts.env ?? process.env, detached: (this.opts.platform ?? process.platform) !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }) as StdioChild)
    } catch (err) {
      this.state = 'failed'
      this.lastError = `Could not start "${command}": ${err instanceof Error ? err.message : String(err)}`
      throw new Error(this.lastError)
    }
    this.child = child

    let buf = ''
    child.stdout?.on('data', (chunk: Buffer | string) => {
      buf += chunk.toString()
      let idx: number
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '')
        buf = buf.slice(idx + 1)
        if (line.trim()) this.handleLine(line)
      }
    })
    let errBuf = ''
    child.stderr?.on('data', (chunk: Buffer | string) => {
      errBuf += chunk.toString()
      let idx: number
      while ((idx = errBuf.indexOf('\n')) >= 0) {
        const line = errBuf.slice(0, idx).replace(/\r$/, '')
        errBuf = errBuf.slice(idx + 1)
        if (line.trim()) this.log(line)
      }
    })

    child.on('error', (err: Error) => {
      this.lastError = `codex app-server error: ${err.message}`
      this.state = 'failed'
      this.failAllPending(new Error(this.lastError))
    })
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.child = null
      if (this.state !== 'stopped') {
        this.state = 'failed'
        this.lastError = `codex app-server exited (code ${code ?? 'null'}, signal ${signal ?? 'null'})`
      }
      this.failAllPending(new Error(this.lastError ?? 'codex app-server exited'))
      const cb = this.onChildExit
      this.onChildExit = null
      cb?.()
    })

    try {
      // Verified handshake: initialize → initialized notification.
      await this.request('initialize', {
        clientInfo: { name: 'ai-talk', version: '0.1.1' },
        capabilities: { experimentalApi: true },
      })
      this.notify('initialized', undefined)

      // Verified thread API: thread/resume or thread/start → result.thread.id
      const resumeId = this.opts.threadId ?? this.opts.session?.threadId ?? null
      let threadResult: { thread?: { id?: string; name?: string | null } }
      if (resumeId) {
        const params: Record<string, unknown> = { threadId: resumeId, excludeTurns: true }
        if (this.opts.cwd) params.cwd = this.opts.cwd
        threadResult = (await this.request('thread/resume', params)) as typeof threadResult
      } else {
        const params: Record<string, unknown> = {}
        if (this.opts.cwd) params.cwd = this.opts.cwd
        if (this.opts.model) params.model = this.opts.model
        if (this.opts.approvalPolicy) params.approvalPolicy = this.opts.approvalPolicy
        if (this.opts.sandbox) params.sandbox = this.opts.sandbox
        threadResult = (await this.request('thread/start', params)) as typeof threadResult
      }
      const id = threadResult?.thread?.id
      if (!id) throw new Error('codex app-server did not return result.thread.id')
      this.threadId = id
      this.opts.session?.adoptThread(id)
      if (typeof threadResult.thread?.name === 'string' && threadResult.thread.name) this.opts.session?.setName(threadResult.thread.name)
      // thread/start also emits a thread/started notification carrying the thread object.
      this.state = 'running'
      this.pump()
    } catch (err) {
      this.state = 'failed'
      this.lastError = err instanceof Error ? err.message : String(err)
      this.log(`app-server start failed: ${this.lastError}`)
      throw err instanceof Error ? err : new Error(this.lastError)
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.state = 'stopped'
    this.queue.length = 0
    this.current = null
    this.busy = false
    this.failAllPending(new Error('bridge stopped'))
    if (!child) return
    try {
      child.stdin?.end()
    } catch {}
    const exited = new Promise<void>(resolve => {
      if (this.child !== child) return resolve()
      this.onChildExit = resolve
    })
    const platform = this.opts.platform ?? process.platform
    const signal = (sig: NodeJS.Signals): void => {
      if (platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch {}
      }
      try {
        child.kill(sig)
      } catch {}
    }
    const waitFor = (ms: number): Promise<boolean> =>
      new Promise(resolve => {
        let settled = false
        const t = setTimeout(() => {
          if (!settled) {
            settled = true
            resolve(false)
          }
        }, ms)
        void exited.then(() => {
          if (!settled) {
            settled = true
            clearTimeout(t)
            resolve(true)
          }
        })
      })
    const gentle = await waitFor(this.opts.stopGraceMs)
    if (!gentle && this.child === child) {
      signal('SIGTERM')
      const term = await waitFor(1_000)
      if (!term && this.child === child) {
        signal('SIGKILL')
        await waitFor(500)
      }
    }
    if (this.child === child) this.child = null
    this.onChildExit = null
  }

  async deliver(text: string, meta: { message_id: string }): Promise<void> {
    if (this.state !== 'running') throw new Error(`codex bridge is not running (state: ${this.state})`)
    this.queue.push({ text, messageId: meta.message_id })
    this.pump()
  }

  private pump(): void {
    if (this.busy || this.state !== 'running' || !this.threadId || this.queue.length === 0) return
    const next = this.queue.shift() as QueuedMessage
    this.busy = true
    this.current = { messageId: next.messageId, turnId: null, delta: '', itemTexts: new Map(), finalText: '', settled: false }
    // Verified: turn/start { threadId, input: [{ type: "text", text }] }
    this.request('turn/start', { threadId: this.threadId, input: [{ type: 'text', text: next.text }] })
      .then(result => {
        const turn = (result as { turn?: { id?: string } } | undefined)?.turn
        if (turn?.id && this.current) this.current.turnId = turn.id
      })
      .catch(err => {
        this.finishCurrent(`(Codex turn could not start: ${err instanceof Error ? err.message : String(err)})`)
      })
  }

  private finishCurrent(text: string): void {
    const cur = this.current
    if (!cur || cur.settled) return
    cur.settled = true
    this.current = null
    this.busy = false
    this.opts.onReply(text, { reply_to: cur.messageId })
    this.pump()
  }

  private handleLine(line: string): void {
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string } }
    try {
      msg = JSON.parse(line) as typeof msg
    } catch {
      this.log(`non-JSON line from codex app-server: ${line.slice(0, 200)}`)
      return
    }
    if (msg.id !== undefined && msg.method === undefined) {
      // response to our request
      const id = typeof msg.id === 'number' ? msg.id : Number(msg.id)
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      if (p.timer) clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(`codex app-server error ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown'}`))
      else p.resolve(msg.result)
      return
    }
    if (msg.id !== undefined && msg.method !== undefined) {
      // server-initiated request (approvals etc.) — ai-talk has no approval authority: answer with an error so the
      // user answers in the Codex terminal/session instead. (Not verified against a live Codex binary.)
      this.respondUnsupported(msg.id, msg.method)
      return
    }
    if (typeof msg.method === 'string') this.handleNotification(msg.method, msg.params ?? {})
  }

  private respondUnsupported(id: number | string, method: string): void {
    this.log(`server request ignored: ${method}`)
    try {
      this.write({ id, error: { code: -32601, message: 'ai-talk does not answer Codex approval/server requests; answer in the Codex session.' } })
    } catch {}
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'item/agentMessage/delta': {
        if (this.current && typeof params.delta === 'string') {
          this.current.delta += params.delta
        }
        return
      }
      case 'item/completed': {
        const item = params.item as { type?: string; id?: string; text?: string; phase?: string | null } | undefined
        if (this.current && item && item.type === 'agentMessage' && typeof item.text === 'string') {
          if (item.id) this.current.itemTexts.set(item.id, item.text)
          if (item.phase === 'final_answer' || item.phase === null || item.phase === undefined) {
            this.current.finalText = item.text
          }
        }
        return
      }
      case 'turn/completed': {
        const turn = params.turn as { id?: string; status?: string; error?: { message?: string } | null; items?: { type?: string; text?: string; phase?: string | null }[] } | undefined
        const cur = this.current
        if (!cur) return
        const status = turn?.status ?? 'unknown'
        if (turn?.id) cur.turnId = turn.id
        let text = cur.finalText
        if (!text && Array.isArray(turn?.items)) {
          for (const it of turn.items) {
            if (it?.type === 'agentMessage' && typeof it.text === 'string' && it.text.trim()) {
              if (it.phase === 'final_answer' || it.phase === null || it.phase === undefined) text = it.text
            }
          }
        }
        if (!text && cur.itemTexts.size > 0) text = Array.from(cur.itemTexts.values()).pop() ?? ''
        if (!text) text = cur.delta
        if (status !== 'completed') {
          const reason = turn?.error?.message ? `: ${turn.error.message}` : ''
          text = text ? `${text}\n\n(Codex turn ${status}${reason})` : `(Codex turn ${status}${reason})`
        }
        this.finishCurrent(text)
        return
      }
      case 'thread/name/updated': {
        // Defensive: exact field names of ThreadNameUpdatedNotification were not verified.
        const name = (params.threadName ?? params.name ?? params.newName) as unknown
        if (typeof name === 'string' && name) this.opts.session?.setName(name)
        return
      }
      case 'error': {
        const err = params.error as { message?: string } | undefined
        this.log(`codex app-server error notification: ${err?.message ?? JSON.stringify(params).slice(0, 200)}`)
        return
      }
      default:
        // turn/started, item/started, thread/started, … — not needed for the reply text.
        return
    }
  }

  private write(obj: unknown): void {
    const child = this.child
    if (!child?.stdin) throw new Error('codex app-server stdin is not available')
    child.stdin.write(JSON.stringify(obj) + '\n')
  }

  private notify(method: string, params: unknown): void {
    const msg: Record<string, unknown> = { method }
    if (params !== undefined) msg.params = params
    this.write(msg)
  }

  private request(method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`codex app-server request timed out: ${method}`))
      }, this.opts.requestTimeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.write({ id, method, params })
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private failAllPending(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }
}
