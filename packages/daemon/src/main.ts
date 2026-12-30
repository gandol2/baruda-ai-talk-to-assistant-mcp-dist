/** The resident ai-talk process of this PC. Started by ensureDaemon() (core/src/daemon-client.ts). */

import { mkdirSync, statSync, truncateSync, appendFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { savedTunnel } from '../../adapters/register.ts'
import { ensureDaemon, runtimeFile } from '../../core/src/daemon-client.ts'
import { cloudflaredSpawner, stopLeftover } from './cloudflared-child.ts'
import { Daemon } from './daemon.ts'

const LOG_MAX = 1 << 20
const logFile = runtimeFile('daemon.log')
mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 })

function log(line: string): void {
  try {
    if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > LOG_MAX) truncateSync(logFile)
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
  } catch {}
}

process.on('unhandledRejection', err => log(`unhandled rejection: ${err}`))
process.on('uncaughtException', err => log(`uncaught exception: ${err}`))

// The window that started this may be older than the saved tunnel settings, and every chat depends on them.
// A home or port of its own means a separate setup, which says itself what it wants.
if (!process.env.AI_TALK_HOME && !process.env.AI_TALK_CONTROL_PORT) Object.assign(process.env, savedTunnel())

const note = runtimeFile('cloudflared.json')
const idleMinutes = Number(process.env.AI_TALK_IDLE_MINUTES)
const daemon = new Daemon({ log, idleMs: idleMinutes > 0 ? idleMinutes * 60_000 : undefined, spawnFn: cloudflaredSpawner(note, log), onStop: restart => void end(restart) })

let ending = false
async function end(restart: boolean): Promise<void> {
  if (ending) return
  ending = true
  log(restart ? 'restarting' : 'stopping')
  setTimeout(() => process.exit(0), restart ? 30_000 : 8_000)
  await daemon.stop()
  if (restart) await ensureDaemon().catch(err => log(String(err)))
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void end(false))

try {
  await daemon.start()
} catch (err) {
  // Another daemon has the port: that one serves everybody.
  if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') log(`could not start: ${err}`)
  process.exit(0)
}
log(`listening on 127.0.0.1:${daemon.port} (pid ${process.pid})`)
await stopLeftover(note, log)
