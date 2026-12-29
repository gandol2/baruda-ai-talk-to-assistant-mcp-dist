#!/usr/bin/env bun
/**
 * ai-talk — Pi Agent bridge entry (push mode). The user runs this in a terminal:
 *
 *   bun <app>/packages/adapters/pi-agent/src/bridge-cli.ts [--local] [--seconds N]
 *       [--cwd DIR] [--approval-seconds N] [-- <extra pi arguments>]
 *
 * It opens the channel, starts `pi --mode rpc`, shows the invite, and on Ctrl+C closes the
 * channel, the tunnel and Pi. Pi's approval dialogs are answered here, by the user only.
 * See docs/setup/pi-agent.md.
 */

import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Channel, ChannelHttpServer, createLazyPortBinding, createTunnelFromEnv, detectLang, openFailedText, resolveRequestedPort } from '../../../core/src/index.ts'
import type { LazyPortBinding } from '../../../core/src/index.ts'
import { PiRpcBridge } from './rpc-bridge.ts'
import type { PiDialogAnswer, PiDialogRequest } from './rpc-bridge.ts'
import { PiSession } from './session.ts'

export interface BridgeCliOptions {
  local: boolean
  seconds: number | undefined
  cwd: string
  approvalSeconds: number
  piArgs: string[]
}

export function parseBridgeArgs(argv: string[], cwd = process.cwd()): BridgeCliOptions {
  const out: BridgeCliOptions = { local: false, seconds: undefined, cwd, approvalSeconds: 300, piArgs: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${arg} needs a value`)
      return v
    }
    const number = (): number => {
      const n = Number(value())
      if (!Number.isFinite(n) || n <= 0) throw new Error(`${arg} needs a positive number`)
      return n
    }
    if (arg === '--') {
      out.piArgs = argv.slice(i + 1)
      break
    }
    if (arg === '--local') out.local = true
    else if (arg === '--seconds') out.seconds = number()
    else if (arg === '--approval-seconds') out.approvalSeconds = number()
    else if (arg === '--cwd') out.cwd = resolve(cwd, value())
    else {
      // Bun drops a "--" that comes right after the script name, so it may never reach us.
      throw new Error(`unknown option: ${arg}. To pass it to pi, put a bridge option before "--", for example: --seconds 120 -- ${arg}`)
    }
  }
  // `bun run --cwd <adapter folder> bridge` moves into the adapter folder: the project must be named then.
  if (resolve(out.cwd) === resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
    throw new Error('--cwd <your project folder> is required when started from the adapter folder')
  }
  return out
}

/** Remove control characters (ESC and friends) and bidi overrides so text cannot disguise the screen. */
export function sanitizeTerminal(text: string): string {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
}

/** Outside text is indented line by line, so it cannot pose as the bridge's own lines. */
export function quoteBlock(text: string): string {
  return sanitizeTerminal(text)
    .split('\n')
    .map(line => `  | ${line}`)
    .join('\n')
}

export interface Terminal {
  dialog(request: PiDialogRequest, signal: AbortSignal): Promise<PiDialogAnswer>
  close(): void
}

/** One readline for the whole run. A line typed while nothing is being asked is thrown away. */
export function createTerminal(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  options: { lang?: 'ko' | 'en'; onInterrupt?: () => void } = {},
): Terminal {
  const t = (ko: string, en: string): string => (options.lang === 'en' ? en : ko)
  const tty = (input as { isTTY?: boolean }).isTTY === true
  const rl = createInterface({ input, output, terminal: tty, prompt: '' })
  let pending: ((line: string | null) => void) | null = null
  let closed = false
  const settle = (line: string | null): void => {
    const p = pending
    pending = null
    p?.(line)
  }
  rl.on('line', line => settle(line))
  rl.on('close', () => {
    closed = true
    settle(null)
  })
  rl.on('SIGINT', () => options.onInterrupt?.())

  const ask = (question: string, signal: AbortSignal): Promise<string | null> => {
    if (closed || signal.aborted) return Promise.resolve(null)
    // Drop half-typed input from before the question.
    if (tty) {
      rl.write(null, { ctrl: true, name: 'e' })
      rl.write(null, { ctrl: true, name: 'u' })
    }
    return new Promise(done => {
      const onAbort = (): void => {
        output.write(`\n${t('(요청이 취소됐습니다)', '(request cancelled)')}\n`)
        settle(null)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      pending = line => {
        signal.removeEventListener('abort', onAbort)
        done(line)
      }
      output.write(question)
    })
  }

  return {
    async dialog(request, signal) {
      const head = [
        '',
        t('=== Pi 가 승인/입력을 기다립니다 (이 터미널에서 직접 답하세요) ===', '=== Pi is waiting for approval or input (answer in this terminal) ==='),
        quoteBlock([request.title, request.message].filter(Boolean).join('\n')),
      ]
      if (request.method === 'select') {
        const choices = request.options ?? []
        head.push(...choices.map((c, i) => `  ${i + 1}) ${sanitizeTerminal(c).replace(/\n/g, ' ')}`))
        const line = await ask(`${head.join('\n')}\n${t('번호 (Enter = 취소): ', 'Number (Enter = cancel): ')}`, signal)
        const picked = line !== null && /^\s*\d+\s*$/.test(line) ? choices[Number(line) - 1] : undefined
        return picked === undefined ? null : { value: picked }
      }
      if (request.method === 'confirm') {
        const line = (await ask(`${head.join('\n')}\n${t('y = 예, n = 아니오, Enter = 취소: ', 'y = yes, n = no, Enter = cancel: ')}`, signal))
          ?.trim()
          .toLowerCase()
        return line === 'y' ? { confirmed: true } : line === 'n' ? { confirmed: false } : null
      }
      const hint = request.prefill ?? request.placeholder
      if (hint) head.push(quoteBlock(hint))
      const line = await ask(`${head.join('\n')}\n${t('한 줄 입력 (Enter = 취소): ', 'One line (Enter = cancel): ')}`, signal)
      return line ? { value: line } : null
    },
    close() {
      rl.close()
    },
  }
}

export async function runBridge(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const args = parseBridgeArgs(argv)
  const lang = detectLang(env.AI_TALK_LANG)
  const t = (ko: string, en: string): string => (lang === 'ko' ? ko : en)
  const print = (line: string): void => {
    process.stdout.write(`${line}\n`)
  }
  const log = (line: string): void => {
    process.stderr.write(`ai-talk pi: ${sanitizeTerminal(line)}\n`)
  }

  let shuttingDown = false
  let terminal: Terminal | null = null
  let portBinding: LazyPortBinding | undefined
  const session = new PiSession({ env, cwd: args.cwd })
  const tunnel = createTunnelFromEnv(env, {
    onLog: line => {
      if (env.AI_TALK_DEBUG) log(`cloudflared: ${line}`)
    },
  })

  const shutdown = async (code: number): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    // The exit hooks still kill Pi and cloudflared if something below hangs.
    setTimeout(() => process.exit(code), 15_000).unref()
    print(t('\n정리 중: 채널, 터널, Pi 를 닫습니다.', '\nClosing the channel, the tunnel and Pi.'))
    terminal?.close()
    for (const step of [() => channel.closeChannel('session_ended'), () => portBinding?.release(), () => bridge.stop(), () => tunnel.stop()]) {
      try {
        await step()
      } catch (err) {
        log(`cleanup failed: ${err instanceof Error ? err.message : err}`)
      }
    }
    print(t('닫았습니다.', 'Closed.'))
    process.exit(code)
  }

  if (process.stdin.isTTY) {
    terminal = createTerminal(process.stdin, process.stdout, { lang, onInterrupt: () => void shutdown(0) })
  }

  const bridge: PiRpcBridge = new PiRpcBridge({
    cwd: args.cwd,
    // The bridged Pi must not open an ai-talk channel of its own.
    args: ['--mode', 'rpc', '--exclude-tools', 'mcp__ai_talk__*', ...args.piArgs],
    env: { ...env, AI_TALK_BRIDGE: '1' },
    session,
    requestTimeoutMs: 60_000,
    dialogTimeoutMs: args.approvalSeconds * 1000,
    onDialog: terminal ? (request, signal) => (terminal as Terminal).dialog(request, signal) : undefined,
    onApprovalNeeded: payload => {
      channel.emitApprovalNeeded(payload)
      if (!terminal) print(t('Pi 의 승인 요청을 취소합니다(터미널 입력 없음).', 'Cancelling a Pi approval request (no terminal input).'))
    },
    onReply: (text, meta) => {
      print(`\n${t('[Pi 답장]', '[Pi reply]')}\n${quoteBlock(text)}`)
      if (channel.emitReply(text, meta.reply_to) === null) {
        print(t('(연결된 어시스턴트가 없어 보내지 않았습니다)', '(not sent: no assistant is connected)'))
      }
    },
    onExit: error => {
      log(error)
      void shutdown(1)
    },
    onLog: log,
  })

  const channel: Channel = new Channel({
    session,
    tunnel,
    lang,
    log: env.AI_TALK_DEBUG ? log : () => {},
    maxWaitSeconds: Number(env.AI_TALK_MAX_WAIT ?? 25),
    onClosed: () => portBinding?.release(),
    sink: {
      deliverMessage: async (content, meta) => {
        print(`\n${t('[어시스턴트 메시지]', '[Message from the assistant]')}\n${quoteBlock(content)}`)
        await bridge.deliver(content, { message_id: meta.message_id })
      },
      notifyStatus: event => {
        if (event === 'connected') print(t('\n어시스턴트가 연결됐습니다.', '\nThe assistant is connected.'))
        else {
          print(t('\n어시스턴트가 채널을 닫았습니다.', '\nThe assistant closed the channel.'))
          void shutdown(0)
        }
      },
      onReset: () => bridge.reset(),
    },
  })
  const server = new ChannelHttpServer(channel, { host: '127.0.0.1', port: resolveRequestedPort(env) })
  const binding = createLazyPortBinding({ server, channel, env, log })
  portBinding = binding

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(sig, () => void shutdown(0))

  try {
    print(t('Pi 를 시작합니다...', 'Starting Pi...'))
    await bridge.start()
    if (shuttingDown) return
    const bound = await binding.ensure()
    if (shuttingDown) return
    if (!bound.ok) {
      log(`${bound.failure.error} ${bound.failure.detail}`)
      print(t(`비서를 연결하지 못했습니다. ${openFailedText(bound.failure, 'ko')}`, `Could not connect your assistant. ${openFailedText(bound.failure, 'en')}`))
      return await shutdown(1)
    }
    const opened = await channel.openChannel({ seconds: args.seconds, local: args.local })
    if (shuttingDown) return
    if (!opened.ok) {
      await binding.release()
      log(`${opened.error} ${opened.detail}`)
      return await shutdown(1)
    }
    const s = opened.session
    print(
      [
        '',
        sanitizeTerminal(`Session: ${s.name || s.project} · id ${s.id} · project ${s.project}`).replace(/\n/g, ' '),
        opened.local
          ? t('범위: 이 PC 안에서만 (터널 없음)', 'Scope: this PC only (no tunnel)')
          : t(
              `범위: 채널을 닫기 전까지 인터넷에서 접속 가능 (${opened.tunnelKind === 'named-tunnel' ? 'Named Tunnel' : 'Quick Tunnel'})`,
              `Scope: reachable from the internet until closed (${opened.tunnelKind === 'named-tunnel' ? 'Named Tunnel' : 'Quick Tunnel'})`,
            ),
        t('아래 두 줄을 어시스턴트에게 붙여 넣으세요:', 'Paste these two lines to your assistant:'),
        '',
        opened.invite,
        '',
        terminal
          ? t('Pi 의 승인 요청은 이 터미널에 뜹니다. 끝내려면 Ctrl+C.', 'Pi approval requests appear here. Ctrl+C to stop.')
          : t('터미널 입력이 없어 Pi 의 승인 요청은 모두 취소됩니다. 끝내려면 Ctrl+C.', 'No terminal input: Pi approval requests are all cancelled. Ctrl+C to stop.'),
      ].join('\n'),
    )
  } catch (err) {
    if (shuttingDown) return
    log(err instanceof Error ? err.message : String(err))
    await shutdown(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBridge(process.argv.slice(2)).catch(err => {
    process.stderr.write(`ai-talk pi: ${err instanceof Error ? err.message : err}\n`)
    process.exit(1)
  })
}
