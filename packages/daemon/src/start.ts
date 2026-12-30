#!/usr/bin/env bun
/**
 * Starts the resident ai-talk process when it is not running.
 *   --restart  stop it first, open connections end (new settings)
 *   --refresh  the same, but wait until no chat is connected (new version)
 *   --stop     only stop it
 */

import { daemonHealth, daemonRequest, ensureDaemon, stopDaemon } from '../../core/src/daemon-client.ts'

const option = process.argv[2] ?? ''
try {
  let later = false
  if (option === '--refresh' && (await daemonHealth())) {
    later = (await daemonRequest<{ later: boolean }>('POST', '/stop', { whenIdle: true }, { timeoutMs: 10_000 })).later
    for (let i = 0; !later && i < 100 && (await daemonHealth()); i++) await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (option === '--restart' || option === '--stop') await stopDaemon()
  if (option !== '--stop' && !later) await ensureDaemon()
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
}
