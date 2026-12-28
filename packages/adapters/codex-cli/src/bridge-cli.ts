#!/usr/bin/env bun
/**
 * Run by the USER in a terminal, from the folder Codex should work in:
 *   bun --no-env-file --config=<adapter>/bunfig.toml <adapter>/src/bridge-cli.ts [options]
 * Opens the channel, shows the invite, and closes everything on Ctrl+C.
 * Needs no npm dependencies.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { startBridgeApp } from './bridge-app.ts'

const USAGE = `ai-talk Codex bridge
  --local                 no tunnel, this PC only
  --seconds <n>           connection code lifetime (15-600, default 120)
  --cwd <dir>             folder Codex works in (default: current folder)
  --sandbox <mode>        read-only | workspace-write (default)
  --approval <policy>     on-request (default) | untrusted
  --approval-timeout <s>  seconds before an unanswered approval is declined (default 120)
  --model <name>
  --resume <thread id>`

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const { values } = parseArgs({
  options: {
    local: { type: 'boolean' },
    seconds: { type: 'string' },
    cwd: { type: 'string' },
    sandbox: { type: 'string', default: 'workspace-write' },
    approval: { type: 'string', default: 'on-request' },
    'approval-timeout': { type: 'string', default: '120' },
    model: { type: 'string' },
    resume: { type: 'string' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  process.stdout.write(`${USAGE}\n`)
  process.exit(0)
}
const sandbox = values.sandbox
const approval = values.approval
if (sandbox !== 'read-only' && sandbox !== 'workspace-write') fail(`--sandbox must be read-only or workspace-write\n${USAGE}`)
if (approval !== 'on-request' && approval !== 'untrusted') fail(`--approval must be on-request or untrusted\n${USAGE}`)
const timeoutSeconds = Number(values['approval-timeout'])
if (!(timeoutSeconds > 0 && timeoutSeconds <= 3600)) fail(`--approval-timeout must be 1-3600 seconds\n${USAGE}`)
const cwd = resolve(values.cwd ?? process.cwd())
// `bun run --cwd <adapter> bridge` would point Codex at ai-talk itself.
if (cwd === dirname(dirname(fileURLToPath(import.meta.url)))) fail('Run this from your work folder, or pass --cwd <your work folder>.')
// Opening a channel is the user's act, and approvals need someone to answer them.
if (!process.stdin.isTTY) fail('Run this yourself in an interactive terminal (PowerShell, Windows Terminal, …): stdin is not a terminal.')

const abort = new AbortController()
let signals = 0
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
  process.on(signal, () => {
    if (++signals > 1) process.exit(1)
    abort.abort()
  })
}

const app = await startBridgeApp({
  cwd,
  input: process.stdin,
  output: process.stdout,
  interactive: true,
  local: values.local,
  seconds: values.seconds ? Number(values.seconds) : undefined,
  sandbox,
  approvalPolicy: approval,
  approvalTimeoutMs: timeoutSeconds * 1000,
  model: values.model,
  resume: values.resume,
  signal: abort.signal,
  onForceExit: () => process.exit(1),
  onLog: line => {
    if (process.env.AI_TALK_DEBUG === '1') process.stderr.write(`ai-talk codex: ${line}\n`)
  },
}).catch(err => fail(err instanceof Error ? err.message : String(err)))

await app.done
process.exit(0)
