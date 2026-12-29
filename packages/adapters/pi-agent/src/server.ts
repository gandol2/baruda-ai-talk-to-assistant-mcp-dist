#!/usr/bin/env bun
/**
 * ai-talk — Pi Agent adapter entry (stdio MCP server, pull mode).
 * Wire it into ~/.pi/agent/mcp.json (or `.pi/mcp.json` / `pi mcp add`) using src/config.ts.
 *
 * Starts the core Channel (local 127.0.0.1 HTTP + Cloudflare Quick Tunnel via cloudflared,
 * auto-installed when missing) and exposes channel_on / channel_off / channel_status /
 * next_message / reply. For the RPC push bridge see src/rpc-bridge.ts.
 * See docs/setup/pi-agent.md.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Channel, ChannelHttpServer, MessageInbox, createLazyPortBinding, createTunnelFromEnv, detectLang, resolveRequestedPort } from '../../../core/src/index.ts'
import type { LazyPortBinding } from '../../../core/src/index.ts'
import { PiSession } from './session.ts'
import { channelInboxSink, createChannelMcpServer } from './mcp-server.ts'
import type { ChannelInboundMessage } from './mcp-server.ts'

const log = (line: string): void => {
  process.stderr.write(`ai-talk pi: ${line}\n`)
}

const env = process.env
const session = new PiSession({ env })
const inbox = new MessageInbox<ChannelInboundMessage>()
const tunnel = createTunnelFromEnv(env, { onLog: line => log(`cloudflared: ${line}`) })
const requestedPort = resolveRequestedPort(env)
let portBinding: LazyPortBinding | undefined
const channel = new Channel({
  session,
  sink: channelInboxSink(inbox, log),
  tunnel,
  port: requestedPort,
  maxWaitSeconds: Number(env.AI_TALK_MAX_WAIT ?? 25),
  lang: detectLang(env.AI_TALK_LANG),
  log,
  // Any close (channel_off, assistant /close, shutdown) releases the local port.
  onClosed: () => portBinding?.release(),
})
const httpServer = new ChannelHttpServer(channel, { host: '127.0.0.1', port: requestedPort })
const binding = createLazyPortBinding({ server: httpServer, channel, log })
portBinding = binding
const { server } = createChannelMcpServer({ channel, inbox, log, agentLabel: 'Pi Agent', port: binding })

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
    await binding.release()
  } catch {}
  bye()
}
process.stdin.on('end', () => void shutdown())
process.stdin.on('close', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
process.on('SIGHUP', () => void shutdown())
