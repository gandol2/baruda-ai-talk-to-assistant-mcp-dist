#!/usr/bin/env bun
/** The same as mcp.sh, for a PC without Git Bash. Usage: mcp.ts claude|codex */

import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { daemonRequest, ensureDaemon, runtimeFile } from '../core/src/daemon-client.ts'

const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const kind = process.argv[2] === 'codex' ? 'codex' : 'claude'
const headers = { 'x-ai-talk-child': String(process.pid), 'x-ai-talk-codex-home': process.env.AI_TALK_CODEX_HOME ?? '' }

interface Message {
  id?: string | number
  method?: string
  params?: { protocolVersion?: string }
}

/** What the daemon left for us to say. Only the first chat after an installation has to start it. */
async function known(name: string): Promise<string> {
  const read = (): string => readFileSync(runtimeFile(`mcp-${kind}.${name}`), 'utf8').trim()
  try {
    return read()
  } catch {
    await ensureDaemon()
    return read()
  }
}

const post = (message: Message): Promise<object> => daemonRequest<object>('POST', `/mcp/${kind}`, message, { headers })

async function call(message: Message): Promise<object> {
  try {
    return await post(message).catch(async err => {
      // Nobody is listening, so nobody got the call. A call that was cut is not repeated: it may have had its effect.
      if ((err as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw err
      await ensureDaemon()
      return post(message)
    })
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    return { result: { isError: true, content: [{ type: 'text', text: `The ai-talk background program on this computer did not answer. ${why} Tell the user in plain words, and try once more only when they ask.` }] } }
  }
}

async function answer(message: Message): Promise<object> {
  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion ?? ''
      return { result: { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS.at(-1), ...JSON.parse(`{${await known('init')}`) } }
    }
    case 'tools/list':
      return { result: JSON.parse(await known('tools')) }
    case 'tools/call':
      return call(message)
    case 'ping':
      return { result: {} }
    default:
      return { error: { code: -32601, message: 'method not found' } }
  }
}

async function handle(line: string): Promise<void> {
  const message = JSON.parse(line) as Message
  if (message.method === 'notifications/cancelled') await post(message)
  if (!message.method || message.id === undefined) return
  const given = await answer(message).catch(err => ({ error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }))
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...given })}\n`)
}

for await (const line of createInterface({ input: process.stdin })) void handle(line).catch(() => {})
process.exit(0)
