#!/usr/bin/env bun
/**
 * ai-talk — Codex CLI adapter entry (stdio MCP server, pull mode).
 * Wire it into ~/.codex/config.toml with the snippet from src/config.ts (codexMcpConfigSnippet).
 *
 * Starts the core Channel (local 127.0.0.1 HTTP + Cloudflare Quick Tunnel via cloudflared,
 * auto-installed when missing) and exposes the MCP tools channel_on / channel_off /
 * channel_status / next_message / reply. See docs/setup/codex-cli.md.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Channel, ChannelHttpServer, MessageInbox, QuickTunnel, detectLang } from '../../../core/src/index.ts'
import { CodexSession } from './session.ts'
import { channelInboxSink, createChannelMcpServer } from './mcp-server.ts'
import type { ChannelInboundMessage } from './mcp-server.ts'

const log = (line: string): void => {
  process.stderr.write(`ai-talk codex: ${line}\n`)
}

const env = process.env
const session = new CodexSession({ env })
const inbox = new MessageInbox<ChannelInboundMessage>()
const tunnel = new QuickTunnel({
  binary: env.AI_TALK_CLOUDFLARED_BINARY || undefined,
  onLog: line => log(`cloudflared: ${line}`),
})
const requestedPort = Number(env.AI_TALK_PORT ?? 0) || 0
const channel = new Channel({
  session,
  sink: channelInboxSink(inbox, log),
  tunnel,
  port: requestedPort,
  maxWaitSeconds: Number(env.AI_TALK_MAX_WAIT ?? 25),
  lang: detectLang(env.AI_TALK_LANG),
  log,
})
const httpServer = new ChannelHttpServer(channel, { host: '127.0.0.1', port: requestedPort })
const { server } = createChannelMcpServer({
  channel,
  inbox,
  log,
  agentLabel: 'Codex CLI',
  onThread: threadId => {
    // An explicit AI_TALK_SESSION_ID wins.
    if (!env.AI_TALK_SESSION_ID) session.adoptThread(threadId)
  },
})

process.on('unhandledRejection', err => log(`unhandled rejection: ${err}`))
process.on('uncaughtException', err => log(`uncaught exception: ${err}`))

const bound = await httpServer.start()
log(`waiting (closed) — 127.0.0.1:${bound.port}, session ${session.id()}, project ${session.project}`)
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
    await httpServer.stop()
  } catch {}
  bye()
}
process.stdin.on('end', () => void shutdown())
process.stdin.on('close', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
process.on('SIGHUP', () => void shutdown())
