/**
 * Codex CLI session bridge, wired to ai-talk-core.
 *
 * Implements the push model against `codex app-server` (JSON-RPC 2.0 over stdio JSONL, no
 * "jsonrpc" header on the wire):
 *   - initialize   { clientInfo: { name, version }, capabilities: { experimentalApi: true } } → then
 *                  notification { method: "initialized" }
 *   - thread/start { cwd?, model?, approvalPolicy?, sandbox?, approvalsReviewer?,
 *                  developerInstructions? } → result.thread.id
 *     thread/resume { threadId, excludeTurns: true, … } → result.thread.id
 *   - turn/start   { threadId, input: [{ type: "text", text }] } → result.turn.id
 *   - turn/interrupt { threadId, turnId }
 *   - notifications: turn/started, item/started (fileChange items carry the changed paths and diffs),
 *     item/agentMessage/delta, item/completed, turn/completed, thread/name/updated
 *   - server requests: item/commandExecution/requestApproval, item/fileChange/requestApproval,
 *     item/permissions/requestApproval, execCommandApproval, applyPatchApproval,
 *     mcpServer/elicitation/request
 *
 * Request / response shapes follow `codex app-server generate-json-schema --experimental` (0.147.0).
 * What was run against the real binary is recorded in docs/setup/codex-cli.md.
 * Unit tests run the bridge against a mock app-server script.
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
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

/** A tool call the app-server wants the local user to approve, once. */
export interface CodexApprovalRequest {
  kind: 'command' | 'file_change' | 'permissions'
  /** Short text, shown to the remote assistant. */
  summary: string
  /** Everything the user needs to decide, untruncated. Untrusted text: sanitize before printing. */
  details: string
}

export interface CodexBridge {
  start(): Promise<void>
  stop(): Promise<void>
  /** Send an inbound channel message as a user turn. The agent's final text goes to onReply. */
  deliver(text: string, meta: { message_id: string }): Promise<void>
  /** The sender is gone: drop queued messages, interrupt the running turn and discard its answer. */
  reset(): void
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
  /** Who reviews approvals. 'user' keeps a configured auto reviewer from answering for the user. */
  approvalsReviewer?: string
  developerInstructions?: string
  /**
   * Ask the local user. Only a resolved `true` approves, and only that one request. `signal` aborts
   * when the request is moot. Without this callback every request is declined.
   */
  onApproval?: (request: CodexApprovalRequest, signal: AbortSignal) => Promise<boolean>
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

interface CurrentTurn {
  messageId: string
  turnId: string | null
  delta: string
  itemTexts: Map<string, string>
  finalText: string
  settled: boolean
  /** The connection that sent the message is gone: nothing of this turn may leave. */
  discarded: boolean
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
  private current: CurrentTurn | null = null
  private readonly approvals = new Set<AbortController>()
  private readonly fileChanges = new Map<string, string>()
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

  private spawnChild(): StdioChild {
    const { command, args, cwd, spawnFn } = this.opts
    const env = this.opts.env ?? process.env
    const detached = (this.opts.platform ?? process.platform) !== 'win32'
    if (spawnFn) return spawnFn(command, args, { env, detached, stdio: ['pipe', 'pipe', 'pipe'] }) as StdioChild
    return spawn(command, args, {
      env,
      detached,
      cwd: cwd && existsSync(cwd) ? cwd : undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as unknown as StdioChild
  }

  async start(): Promise<void> {
    if (this.state === 'running') return
    this.state = 'starting'
    this.lastError = null
    let child: StdioChild
    try {
      child = this.spawnChild()
    } catch (err) {
      this.state = 'failed'
      this.lastError = `Could not start "${this.opts.command}": ${err instanceof Error ? err.message : String(err)}`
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
      this.abortApprovals()
      this.failAllPending(new Error(this.lastError ?? 'codex app-server exited'))
      const cb = this.onChildExit
      this.onChildExit = null
      cb?.()
    })

    try {
      // Verified handshake: initialize → initialized notification.
      await this.request('initialize', {
        clientInfo: { name: 'ai-talk', version: '0.2.1' },
        capabilities: { experimentalApi: true },
      })
      this.notify('initialized', undefined)

      const overrides: Record<string, unknown> = {}
      if (this.opts.cwd) overrides.cwd = this.opts.cwd
      if (this.opts.approvalPolicy) overrides.approvalPolicy = this.opts.approvalPolicy
      if (this.opts.sandbox) overrides.sandbox = this.opts.sandbox
      if (this.opts.approvalsReviewer) overrides.approvalsReviewer = this.opts.approvalsReviewer
      if (this.opts.developerInstructions) overrides.developerInstructions = this.opts.developerInstructions

      // thread/resume or thread/start → result.thread.id
      const resumeId = this.opts.threadId ?? this.opts.session?.threadId ?? null
      let threadResult: { thread?: { id?: string; name?: string | null } }
      if (resumeId) {
        threadResult = (await this.request('thread/resume', { threadId: resumeId, excludeTurns: true, ...overrides })) as typeof threadResult
      } else {
        const params: Record<string, unknown> = { ...overrides }
        if (this.opts.model) params.model = this.opts.model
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
    this.abortApprovals()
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
      // Windows has no process groups: end the tree under OUR child's pid.
      if (platform === 'win32' && child.pid && !this.opts.spawnFn) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        return
      }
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

  reset(): void {
    this.queue.length = 0
    const cur = this.current
    if (!cur || cur.discarded) return
    cur.discarded = true
    this.abortApprovals()
    // Without a turn id yet, the interrupt is sent as soon as the id arrives.
    if (cur.turnId) this.interrupt(cur.turnId)
  }

  private setTurnId(turnId: string): void {
    const cur = this.current
    if (!cur || cur.turnId) return
    cur.turnId = turnId
    if (cur.discarded) this.interrupt(turnId)
  }

  private interrupt(turnId: string): void {
    this.request('turn/interrupt', { threadId: this.threadId, turnId }).catch(err => {
      this.log(`turn/interrupt failed: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  private abortApprovals(): void {
    for (const ac of this.approvals) ac.abort()
    this.approvals.clear()
  }

  private pump(): void {
    if (this.busy || this.state !== 'running' || !this.threadId || this.queue.length === 0) return
    const next = this.queue.shift() as QueuedMessage
    this.busy = true
    const turn: CurrentTurn = { messageId: next.messageId, turnId: null, delta: '', itemTexts: new Map(), finalText: '', settled: false, discarded: false }
    this.current = turn
    // Verified: turn/start { threadId, input: [{ type: "text", text }] }
    this.request('turn/start', { threadId: this.threadId, input: [{ type: 'text', text: next.text }] })
      .then(result => {
        const id = (result as { turn?: { id?: string } } | undefined)?.turn?.id
        if (id && this.current === turn) this.setTurnId(id)
      })
      .catch(err => {
        if (this.current === turn) this.finishCurrent(`(Codex turn could not start: ${err instanceof Error ? err.message : String(err)})`)
      })
  }

  private finishCurrent(text: string): void {
    const cur = this.current
    if (!cur || cur.settled) return
    cur.settled = true
    this.current = null
    this.busy = false
    this.abortApprovals()
    this.fileChanges.clear()
    if (!cur.discarded) this.opts.onReply(text, { reply_to: cur.messageId })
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
      // server-initiated request: approvals go to the local user, never to the channel.
      void this.handleServerRequest(msg.id, msg.method, msg.params ?? {})
      return
    }
    if (typeof msg.method === 'string') this.handleNotification(msg.method, msg.params ?? {})
  }

  private async handleServerRequest(id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
    const respond = (body: { result: unknown } | { error: { code: number; message: string } }): void => {
      try {
        this.write({ id, ...body })
      } catch (err) {
        this.log(`could not answer ${method}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const text = (value: unknown): string => (typeof value === 'string' ? value : '')
    const reason = text(params.reason) && `reason: ${text(params.reason)}`
    const cwd = text(params.cwd) && `folder: ${text(params.cwd)}`
    const command = Array.isArray(params.command) ? params.command.map(a => JSON.stringify(a)).join(' ') : text(params.command)
    const json = (label: string, value: unknown): string => (value ? `${label}: ${JSON.stringify(value, null, 2)}` : '')
    const lines = (...parts: string[]): string => parts.filter(Boolean).join('\n')
    const turnId = text(params.turnId)

    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const ok = await this.askUser(turnId, {
          kind: 'command',
          summary: command || text(params.reason) || 'command execution',
          details: lines(
            command && `command: ${command}`,
            cwd,
            reason,
            json('network access', params.networkApprovalContext),
            json('additional permissions', params.additionalPermissions),
          ),
        })
        return respond({ result: { decision: ok ? 'accept' : 'decline' } })
      }
      case 'item/fileChange/requestApproval': {
        const changes = this.fileChanges.get(text(params.itemId)) ?? ''
        const ok = await this.askUser(turnId, {
          kind: 'file_change',
          summary: text(params.reason) || 'file change',
          details: lines(
            changes || '(the changed files were not reported)',
            text(params.grantRoot) && `also asks for write access under: ${text(params.grantRoot)}`,
            reason,
          ),
        })
        return respond({ result: { decision: ok ? 'accept' : 'decline' } })
      }
      case 'item/permissions/requestApproval': {
        const ok = await this.askUser(turnId, {
          kind: 'permissions',
          summary: text(params.reason) || 'additional permissions',
          details: lines(json('extra permissions for the rest of this turn', params.permissions), cwd, reason),
        })
        return respond({ result: { permissions: ok ? params.permissions : {}, scope: 'turn' } })
      }
      case 'execCommandApproval':
      case 'applyPatchApproval': {
        const patch = method === 'applyPatchApproval'
        const ok = await this.askUser('', {
          kind: patch ? 'file_change' : 'command',
          summary: command || text(params.reason) || (patch ? 'file change' : 'command execution'),
          details: lines(command && `command: ${command}`, json('file changes', params.fileChanges), cwd, reason),
        })
        return respond({ result: { decision: ok ? 'approved' : 'denied' } })
      }
      case 'mcpServer/elicitation/request':
        this.log('an MCP server asked for input or approval: declined')
        return respond({ result: { action: 'decline' } })
      default:
        this.log(`server request not supported: ${method}`)
        return respond({ error: { code: -32601, message: 'ai-talk does not answer this Codex request.' } })
    }
  }

  private async askUser(turnId: string, request: CodexApprovalRequest): Promise<boolean> {
    const cur = this.current
    // Nothing is approved, or announced, for a turn whose sender is gone.
    if (!this.opts.onApproval || !cur || cur.discarded) return false
    if (turnId && cur.turnId && turnId !== cur.turnId) return false
    const ac = new AbortController()
    this.approvals.add(ac)
    try {
      const ok = await this.opts.onApproval(request, ac.signal)
      return ok === true && !ac.signal.aborted
    } catch (err) {
      this.log(`approval prompt failed: ${err instanceof Error ? err.message : String(err)}`)
      return false
    } finally {
      this.approvals.delete(ac)
    }
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'turn/started': {
        const id = (params.turn as { id?: string } | undefined)?.id
        if (id) this.setTurnId(id)
        return
      }
      case 'item/started': {
        const item = params.item as { type?: string; id?: string; changes?: { path?: string; kind?: unknown; diff?: string }[] } | undefined
        if (item?.type === 'fileChange' && item.id && Array.isArray(item.changes)) {
          this.fileChanges.set(
            item.id,
            item.changes.map(c => `${JSON.stringify(c.kind)} ${c.path}\n${c.diff ?? ''}`).join('\n'),
          )
        }
        return
      }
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
        if (turn?.id && cur.turnId && turn.id !== cur.turnId) return
        const status = turn?.status ?? 'unknown'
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
        // Schema: { threadId, threadName }. The other names are kept as a fallback.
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
