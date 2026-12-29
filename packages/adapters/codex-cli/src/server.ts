#!/usr/bin/env bun
/**
 * ai-talk — Codex CLI adapter entry (stdio MCP server; wakes the session through `codex queue`).
 * Wire it into ~/.codex/config.toml with the snippet from src/config.ts (codexMcpConfigSnippet).
 *
 * Starts the core Channel (local 127.0.0.1 HTTP + Cloudflare Quick Tunnel via cloudflared,
 * auto-installed when missing) and exposes the MCP tools channel_on / channel_off /
 * channel_status / next_message / reply. See docs/setup/codex-cli.md.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Channel, ChannelHttpServer, MessageInbox, checkForUpdate, createLazyPortBinding, createTunnelFromEnv, detectLang, resolveRequestedPort } from '../../../core/src/index.ts'
import type { LazyPortBinding } from '../../../core/src/index.ts'
import { CodexSession } from './session.ts'
import { channelInboxSink, createChannelMcpServer } from './mcp-server.ts'
import type { ChannelInboundMessage } from './mcp-server.ts'
import { ScreenWatch } from './screen.ts'
import { CodexWaker, WAKE_NOTICE, codexRunner } from './wake.ts'

const log = (line: string): void => {
  process.stderr.write(`ai-talk codex: ${line}\n`)
}

const env = process.env
const session = new CodexSession({ env })
const inbox = new MessageInbox<ChannelInboundMessage>()
const lang = detectLang(env.AI_TALK_LANG)
const waker = new CodexWaker({ run: codexRunner(env), notice: WAKE_NOTICE[lang], unread: () => inbox.size(), log })
const screen = new ScreenWatch({
  onGone: () => {
    log('the Codex screen was closed; closing the channel')
    void channel.closeChannel('session_ended')
  },
})
const tunnel = createTunnelFromEnv(env, { onLog: line => log(`cloudflared: ${line}`) })
const requestedPort = resolveRequestedPort(env)
let portBinding: LazyPortBinding | undefined
const channel = new Channel({
  session,
  sink: channelInboxSink(inbox, log, () => void waker.wake()),
  tunnel,
  port: requestedPort,
  maxWaitSeconds: Number(env.AI_TALK_MAX_WAIT ?? 25),
  lang,
  silentNotice: {
    afterMs: 90_000,
    text:
      lang === 'ko'
        ? '세션에서 아직 반응이 없습니다. 작업 중일 수도 있습니다. 계속 반응이 없으면 사용자에게 Codex 화면에서 "비서 메시지 확인해 줘"라고 입력해 달라고 하세요.'
        : 'The session has not reacted yet. It may still be working. If it stays silent, ask the user to type "check my assistant\'s messages" in the Codex screen.',
  },
  log,
  // Any close (channel_off, assistant /close, closed screen, shutdown) releases the local port.
  onClosed: () => portBinding?.release(),
})
const httpServer = new ChannelHttpServer(channel, { host: '127.0.0.1', port: requestedPort })
portBinding = createLazyPortBinding({ server: httpServer, channel, log })
// A new chat starts this server, and Codex reads the instructions once, now. Waits 1.5 s at most.
const update = await checkForUpdate('codex')
const { server } = createChannelMcpServer({
  update,
  channel,
  inbox,
  log,
  agentLabel: 'Codex CLI',
  waker,
  port: portBinding,
  onOpened: () => {
    if (session.threadId && !env.AI_TALK_SESSION_ID) void screen.start(session.threadId).then(n => log(`watching ${n} Codex screen(s)`))
  },
  onThread: threadId => {
    // An explicit AI_TALK_SESSION_ID wins.
    if (!env.AI_TALK_SESSION_ID) session.adoptThread(threadId)
    waker.setThread(threadId)
  },
})

process.on('unhandledRejection', err => log(`unhandled rejection: ${err}`))
process.on('uncaughtException', err => log(`uncaught exception: ${err}`))

// The MCP handshake starts right away over stdio; the local port is bound lazily on channel_on,
// so extra chats that never connect never collide on the shared (Named Tunnel) port.
log(`waiting (closed) — 127.0.0.1:${requestedPort || 'on demand'}, session ${session.id()}, project ${session.project}`)
await server.connect(new StdioServerTransport())

let down = false
async function shutdown(): Promise<void> {
  if (down) return
  down = true
  const bye = (): never => process.exit(0)
  setTimeout(bye, 2000).unref?.()
  inbox.close()
  try {
    await channel.closeChannel('session_ended')
  } catch {}
  try {
    await portBinding?.release()
  } catch {}
  bye()
}
process.stdin.on('end', () => void shutdown())
process.stdin.on('close', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
process.on('SIGHUP', () => void shutdown())
