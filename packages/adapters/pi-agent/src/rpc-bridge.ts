/**
 * Pi Agent RPC bridge — draft, wired to ai-talk-core.
 *
 * Drives a long-lived `pi --mode rpc` child process through its JSONL stdin/stdout protocol.
 * Facts verified 2026-12-28 via Context7 (earendil-works/pi packages/coding-agent/docs:
 * cli-integration.md, rpc-commands.md, json.md):
 *   - start: `pi --mode rpc` (stdout = protocol records only, diagnostics on stderr; LF framing)
 *   - command:  { id?, type: "prompt", message, streamingBehavior? }
 *   - response: { id, type: "response", command: "prompt", success, data: { disposition:
 *               "started" | "queued" | "handled" }, error? }
 *   - state:    { id, type: "get_state" } → data { sessionId, sessionName?, sessionFile, … }
 *   - events:   message_update { assistantMessageEvent: { type: "text_delta", contentIndex,
 *               delta } | { type: "text_end", contentIndex, content } … },
 *               message_end { message } (authoritative final message),
 *               agent_end, agent_settled  ← completion: wait for agent_settled
 *   - shutdown: close stdin for an orderly shutdown; SIGTERM/SIGHUP also start an orderly shutdown.
 *
 *   - dialogs:  { type: "extension_ui_request", id, method: "select" | "confirm" | "input" | "editor" }
 *               block until { type: "extension_ui_response", id, value | confirmed | cancelled };
 *               other methods (notify, setStatus, …) take no response (rpc-extension-ui.md, Pi 1.12.0).
 *
 * Dialogs are answered only through `onDialog` (the bridge user's own terminal). Channel messages
 * go to the prompt queue and have no path to a dialog answer.
 * Unit tests run the bridge against a mock `pi --mode rpc` script implementing this contract.
 */

import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcessLike, SpawnLike, SpawnOptionsLike } from '../../../core/src/index.ts'
import type { PiSession } from './session.ts'

export interface PiRpcBridgeStatus {
  state: 'stopped' | 'starting' | 'running' | 'failed'
  pid: number | null
  busy: boolean
  queued: number
  sessionId: string | null
  error: string | null
}

/** A Pi extension dialog that blocks the run until it is answered. */
export interface PiDialogRequest {
  id: string
  method: 'select' | 'confirm' | 'input' | 'editor'
  title: string
  message?: string
  options?: string[]
  placeholder?: string
  prefill?: string
  /** Set by Pi when it resolves the dialog by itself after this many ms. */
  timeout?: number
}

/** null = cancel. */
export type PiDialogAnswer = { value: string } | { confirmed: boolean } | null

export interface PiRpcBridgeOptions {
  /** Default 'pi'. */
  command?: string
  /** Default ['--mode', 'rpc']. */
  args?: string[]
  /** Working directory of the Pi process. */
  cwd?: string
  session?: PiSession
  /** Ask the user at this PC. Omit when there is no terminal: every dialog is then cancelled. */
  onDialog?: (request: PiDialogRequest, signal: AbortSignal) => Promise<PiDialogAnswer>
  /** A dialog is waiting (notification only). */
  onApprovalNeeded?: (payload: { tool_name: string; description: string }) => void
  /** Default 300_000 ms. The dialog is cancelled when it passes. */
  dialogTimeoutMs?: number
  /** Pi ended without stop(). */
  onExit?: (error: string) => void
  /** Kill a process tree on Windows (tests). */
  killTreeFn?: (pid: number) => void
  onReply: (text: string, meta: { reply_to: string }) => void
  onLog?: (line: string) => void
  spawnFn?: SpawnLike
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Timeout for get_state. Default 10_000 ms. */
  requestTimeoutMs?: number
  /** Timeout for one prompt to reach agent_settled. Default 600_000 ms. */
  promptTimeoutMs?: number
  stopGraceMs?: number
}

interface StdioChild extends ChildProcessLike {
  stdin?: { write(chunk: string): boolean; end(): void } | null
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

interface QueuedPrompt {
  text: string
  messageId: string
}

interface CurrentPrompt {
  messageId: string
  delta: string
  textEnd: string
  finalText: string
  settled: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** Why a dialog of this prompt was cancelled (reported in the reply). */
  notes: Set<string>
  /** The connection that sent this prompt is gone: no reply, no dialogs. */
  discarded: boolean
}

const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor'])

const killTree = (pid: number): void => {
  try {
    spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
  } catch {}
}

const defaultSpawn: SpawnLike = (command, args, options) => {
  const child = spawn(command, args, {
    cwd: (options as SpawnOptionsLike & { cwd?: string }).cwd,
    env: options.env,
    detached: options.detached === true,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  return child as unknown as ChildProcessLike
}

function assistantText(message: unknown): string {
  if (!message || typeof message !== 'object') return ''
  const m = message as { role?: string; content?: unknown }
  if (m.role !== 'assistant') return ''
  if (typeof m.content === 'string') return m.content
  if (!Array.isArray(m.content)) return ''
  const parts: string[] = []
  for (const block of m.content) {
    if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
      const t = (block as { text?: unknown }).text
      if (typeof t === 'string') parts.push(t)
    }
  }
  return parts.join('')
}

export class PiRpcBridge {
  private readonly command: string
  private readonly args: string[]
  private readonly cwd: string | undefined
  private readonly session: PiSession | undefined
  private readonly onReply: (text: string, meta: { reply_to: string }) => void
  private readonly onLog: (line: string) => void
  private readonly spawnFn: SpawnLike
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly requestTimeoutMs: number
  private readonly promptTimeoutMs: number
  private readonly stopGraceMs: number

  private child: StdioChild | null = null
  private state: PiRpcBridgeStatus['state'] = 'stopped'
  private lastError: string | null = null
  private nextId = 1
  private readonly pending = new Map<string, PendingRequest>()
  private readonly queue: QueuedPrompt[] = []
  private current: CurrentPrompt | null = null
  private sessionId: string | null = null
  private onChildExit: (() => void) | null = null
  private exitHook: (() => void) | null = null
  private readonly onDialog: PiRpcBridgeOptions['onDialog']
  private readonly onApprovalNeeded: PiRpcBridgeOptions['onApprovalNeeded']
  private readonly onExit: PiRpcBridgeOptions['onExit']
  private readonly dialogTimeoutMs: number
  private readonly killTreeFn: (pid: number) => void
  /** Dialogs are shown one at a time. */
  private dialogChain: Promise<void> = Promise.resolve()
  private readonly dialogs = new Set<AbortController>()
  private toolName = ''
  /** An abort is in flight: hold the queue until Pi is idle again. */
  private aborting = false

  constructor(options: PiRpcBridgeOptions) {
    this.command = options.command ?? 'pi'
    this.args = options.args ?? ['--mode', 'rpc']
    this.cwd = options.cwd
    this.session = options.session
    this.onReply = options.onReply
    this.onLog = options.onLog ?? (() => {})
    this.spawnFn = options.spawnFn ?? defaultSpawn
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000
    this.promptTimeoutMs = options.promptTimeoutMs ?? 600_000
    this.stopGraceMs = options.stopGraceMs ?? 2_000
    this.onDialog = options.onDialog
    this.onApprovalNeeded = options.onApprovalNeeded
    this.onExit = options.onExit
    this.dialogTimeoutMs = options.dialogTimeoutMs ?? 300_000
    this.killTreeFn = options.killTreeFn ?? killTree
  }

  status(): PiRpcBridgeStatus {
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      busy: !!this.current,
      queued: this.queue.length,
      sessionId: this.sessionId,
      error: this.lastError,
    }
  }

  async start(): Promise<void> {
    if (this.state === 'running') return
    this.state = 'starting'
    this.lastError = null
    let child: StdioChild
    try {
      const options = { cwd: this.cwd, env: this.env, detached: this.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }
      child = this.spawnFn(this.command, this.args, options) as StdioChild
    } catch (err) {
      this.state = 'failed'
      this.lastError = `Could not start "${this.command}": ${err instanceof Error ? err.message : String(err)}`
      throw new Error(this.lastError)
    }
    this.child = child
    this.installExitHook()
    // A write after Pi died must not crash the host.
    ;(child.stdin as { on?: (event: string, cb: () => void) => void } | null | undefined)?.on?.('error', () => {})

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
        if (line.trim()) this.onLog(line)
      }
    })

    child.on('error', (err: Error) => {
      this.lastError = `pi --mode rpc error: ${err.message}`
      this.state = 'failed'
      this.failAllPending(new Error(this.lastError))
    })
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.child = null
      this.uninstallExitHook()
      this.cancelDialogs()
      const unexpected = this.state === 'running'
      if (this.state !== 'stopped') {
        this.state = 'failed'
        this.lastError = `pi --mode rpc exited (code ${code ?? 'null'}, signal ${signal ?? 'null'})`
      }
      this.failAllPending(new Error(this.lastError ?? 'pi exited'))
      const cb = this.onChildExit
      this.onChildExit = null
      cb?.()
      if (unexpected) this.onExit?.(this.lastError as string)
    })

    try {
      const stateRec = (await this.request({ type: 'get_state' })) as { success?: boolean; error?: string; data?: unknown }
      if (stateRec && stateRec.success === false) throw new Error(stateRec.error ?? 'get_state failed')
      const stateResult = stateRec
      this.session?.applyState(stateResult?.data)
      const id = (stateResult?.data as { sessionId?: unknown } | undefined)?.sessionId
      if (typeof id === 'string' && id) this.sessionId = id
      this.state = 'running'
      this.pump()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Do not leave a half-started Pi behind.
      await this.stop()
      this.state = 'failed'
      this.lastError = message
      throw err instanceof Error ? err : new Error(message)
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.state = 'stopped'
    this.queue.length = 0
    this.cancelDialogs()
    if (this.current) {
      if (this.current.timer) clearTimeout(this.current.timer)
      this.current = null
    }
    this.failAllPending(new Error('bridge stopped'))
    if (!child) return
    // Verified: closing stdin requests an orderly shutdown; SIGTERM also starts one and both together are safe.
    try {
      child.stdin?.end()
    } catch {}
    const exited = new Promise<void>(resolve => {
      if (this.child !== child) return resolve()
      this.onChildExit = resolve
    })
    const signal = (sig: NodeJS.Signals): void => {
      if (this.platform !== 'win32' && child.pid) {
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
    const ordered = await waitFor(this.stopGraceMs)
    if (!ordered && this.child === child && this.platform === 'win32') {
      // child.kill() ends only the top process (pi.cmd → node → node): take the whole tree first.
      if (child.pid) this.killTreeFn(child.pid)
      signal('SIGKILL')
      await waitFor(2_000)
    } else if (!ordered && this.child === child) {
      signal('SIGTERM')
      const terminated = await waitFor(1_000)
      if (!terminated && this.child === child) {
        signal('SIGKILL')
        await waitFor(500)
      }
    }
    if (this.child === child) this.child = null
    this.onChildExit = null
    this.uninstallExitHook()
  }

  /** The connection that sent the queued instructions is gone (channel closed or newly paired). */
  reset(): void {
    this.queue.length = 0
    if (this.current) this.current.discarded = true
    this.cancelDialogs()
  }

  async deliver(text: string, meta: { message_id: string }): Promise<void> {
    if (this.state !== 'running') throw new Error(`pi bridge is not running (state: ${this.state})`)
    this.queue.push({ text, messageId: meta.message_id })
    this.pump()
  }

  private pump(): void {
    if (this.current || this.aborting || this.state !== 'running' || this.queue.length === 0) return
    const next = this.queue.shift() as QueuedPrompt
    const cur: CurrentPrompt = {
      messageId: next.messageId,
      delta: '',
      textEnd: '',
      finalText: '',
      settled: false,
      timer: null,
      notes: new Set(),
      discarded: false,
    }
    this.current = cur
    this.armPromptTimer(cur)
    // Verified: { id, type: "prompt", message }
    // Pi runs a leading "/" as an extension command, which could change its settings: keep remote text plain.
    const message = next.text.trimStart().startsWith('/') ? `(remote message) ${next.text}` : next.text
    this.request({ type: 'prompt', message }, cur)
      .then(res => {
        const r = res as { success?: boolean; error?: string; data?: { disposition?: string } }
        if (this.current !== cur || cur.settled) return
        if (r && r.success === false) {
          this.finishCurrent(`(Pi rejected the prompt: ${r.error ?? 'unknown error'})`)
          return
        }
        if (r?.data?.disposition === 'handled') {
          // No run started for this prompt (an extension command consumed it).
          this.finishCurrent(cur.finalText || cur.textEnd || cur.delta || '(Pi handled the prompt without starting a run)')
        }
      })
      .catch(err => {
        if (this.current !== cur || cur.settled) return
        this.finishCurrent(`(Pi prompt failed: ${err instanceof Error ? err.message : String(err)})`)
      })
  }

  private armPromptTimer(cur: CurrentPrompt): void {
    if (cur.timer) clearTimeout(cur.timer)
    cur.timer = setTimeout(() => {
      if (this.current !== cur || cur.settled) return
      this.onLog(`prompt did not settle within ${this.promptTimeoutMs} ms`)
      this.cancelDialogs()
      this.aborting = true
      void this.request({ type: 'abort' })
        .catch(() => {})
        .then(() => {
          this.aborting = false
          this.pump()
        })
      this.finishCurrent(`(Pi did not settle within ${Math.round(this.promptTimeoutMs / 1000)} s)`)
    }, this.promptTimeoutMs)
  }

  private cancelDialogs(): void {
    for (const c of this.dialogs) c.abort()
  }

  private handleDialog(rec: Record<string, unknown>): void {
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
    const request: PiDialogRequest = {
      id: String(rec.id),
      method: rec.method as PiDialogRequest['method'],
      title: str(rec.title) ?? '',
      message: str(rec.message),
      options: Array.isArray(rec.options) ? rec.options.map(String) : undefined,
      placeholder: str(rec.placeholder),
      prefill: str(rec.prefill),
      timeout: typeof rec.timeout === 'number' && rec.timeout > 0 ? rec.timeout : undefined,
    }
    const cur = this.current
    // Created now so that reset()/stop() also cancel dialogs still waiting for their turn.
    const controller = new AbortController()
    this.dialogs.add(controller)
    if (cur) {
      // The user's thinking time does not count against the prompt.
      if (cur.timer) clearTimeout(cur.timer)
      cur.timer = null
    }
    if (!cur?.discarded) {
      this.onApprovalNeeded?.({
        tool_name: this.toolName || request.method,
        description: [request.title, request.message].filter(Boolean).join('\n').slice(0, 500),
      })
    }
    this.dialogChain = this.dialogChain
      .then(() => this.answerDialog(request, controller, cur))
      .catch(err => this.onLog(`dialog failed: ${err instanceof Error ? err.message : err}`))
  }

  private async answerDialog(request: PiDialogRequest, controller: AbortController, cur: CurrentPrompt | null): Promise<void> {
    const signal = controller.signal
    let answer: PiDialogAnswer = null
    let reason = ''
    if (signal.aborted || cur?.discarded) {
      reason = 'the request was withdrawn'
    } else if (!this.onDialog) {
      reason = 'no terminal input is available on the bridge'
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = Math.min(this.dialogTimeoutMs, request.timeout ?? Infinity)
      const cancelled = new Promise<null>(resolve => {
        timer = setTimeout(() => {
          reason = `nobody answered at the bridge terminal within ${Math.round(limit / 1000)} s`
          controller.abort()
        }, limit)
        signal.addEventListener('abort', () => resolve(null), { once: true })
      })
      try {
        answer = await Promise.race([this.onDialog(request, signal), cancelled])
      } catch (err) {
        this.onLog(`terminal input failed: ${err instanceof Error ? err.message : err}`)
      }
      clearTimeout(timer)
      if (signal.aborted) answer = null
      if (answer === null) reason ||= 'the request was cancelled at the bridge terminal'
    }
    this.dialogs.delete(controller)

    let body: Record<string, unknown> = { cancelled: true }
    if (answer && request.method === 'confirm') {
      if ('confirmed' in answer) body = { confirmed: answer.confirmed === true }
    } else if (answer && 'value' in answer) {
      if (request.method !== 'select' || request.options?.includes(answer.value)) body = { value: answer.value }
    }
    if (body.cancelled) cur?.notes.add(reason || 'the answer was not valid')
    try {
      this.write({ type: 'extension_ui_response', id: request.id, ...body })
    } catch {}
    if (cur && this.current === cur && !cur.settled && this.dialogs.size === 0) this.armPromptTimer(cur)
  }

  private finishCurrent(text: string): void {
    const cur = this.current
    if (!cur || cur.settled) return
    cur.settled = true
    if (cur.timer) clearTimeout(cur.timer)
    this.current = null
    this.toolName = ''
    this.cancelDialogs()
    if (!cur.discarded) {
      const notes = [...cur.notes].map(n => `(Pi asked for approval or input, and it was not given: ${n}.)`)
      this.onReply([...notes, text || '(Pi finished without a text answer)'].join('\n'), { reply_to: cur.messageId })
    }
    this.pump()
  }

  private handleLine(line: string): void {
    let rec: Record<string, unknown>
    try {
      rec = JSON.parse(line) as Record<string, unknown>
    } catch {
      this.onLog(`non-JSON line from pi: ${line.slice(0, 200)}`)
      return
    }
    const type = rec.type
    if (type === 'response') {
      const id = typeof rec.id === 'string' ? rec.id : undefined
      if (!id) return
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      if (p.timer) clearTimeout(p.timer)
      // Responses (success or failure) are resolved as records; the caller inspects `success`/`error`.
      p.resolve(rec)
      return
    }
    const cur = this.current
    if (type === 'message_update') {
      const ev = rec.assistantMessageEvent as { type?: string; delta?: string; content?: string } | undefined
      if (cur && ev) {
        if (ev.type === 'text_delta' && typeof ev.delta === 'string') cur.delta += ev.delta
        else if (ev.type === 'text_end' && typeof ev.content === 'string' && ev.content) cur.textEnd = ev.content
      }
      return
    }
    if (type === 'message_end') {
      const text = assistantText(rec.message)
      if (cur && text) cur.finalText = text
      return
    }
    if (type === 'agent_end') {
      // One low-level run ended; retries/compaction/follow-ups may follow — completion is agent_settled.
      return
    }
    if (type === 'agent_settled') {
      if (!cur || cur.settled) return
      const text = cur.finalText || cur.textEnd || cur.delta
      this.finishCurrent(text)
      return
    }
    if (type === 'extension_ui_request') {
      if (typeof rec.id === 'string' && DIALOG_METHODS.has(String(rec.method))) this.handleDialog(rec)
      else if (rec.method === 'notify') this.onLog(`notice from pi: ${String(rec.message ?? '')}`)
      return
    }
    if (type === 'tool_execution_start') {
      if (typeof rec.toolName === 'string') this.toolName = rec.toolName
      return
    }
    if (type === 'session_info_changed') {
      // An absent name means it was cleared.
      this.session?.setName(typeof rec.name === 'string' ? rec.name : '')
    }
  }

  private write(obj: unknown): void {
    const child = this.child
    if (!child?.stdin) throw new Error('pi stdin is not available')
    child.stdin.write(JSON.stringify(obj) + '\n')
  }

  private request(payload: Record<string, unknown>, current?: CurrentPrompt): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = `ai-talk-${this.nextId++}`
      const timeoutMs = current ? this.promptTimeoutMs : this.requestTimeoutMs
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`pi request timed out: ${String(payload.type)}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.write({ id, ...payload })
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** Kill the Pi tree if the host exits without stop(). */
  private installExitHook(): void {
    this.uninstallExitHook()
    this.exitHook = () => {
      const pid = this.child?.pid
      if (!pid) return
      if (this.platform === 'win32') return this.killTreeFn(pid)
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }
    process.once('exit', this.exitHook)
  }

  private uninstallExitHook(): void {
    if (this.exitHook) process.removeListener('exit', this.exitHook)
    this.exitHook = null
  }

  private failAllPending(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }
}
