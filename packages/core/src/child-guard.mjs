/**
 * Runs a command and ends it as soon as the process that started us is gone (dist #24).
 *
 *   node child-guard.mjs <command> [args…]
 *
 * The parent keeps our stdin open and never writes to it. However the parent ends (closed window,
 * killed process, crash), the operating system closes that pipe and we stop the command. Without
 * this, a killed session would leave cloudflared, and so a public address, running.
 */

import { spawn, spawnSync } from 'node:child_process'

const [command, ...args] = process.argv.slice(2)
const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
// Not 'inherit': writing to the pipes of a dead parent must not disturb the command or us.
for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  to.on('error', () => {})
  from.on('data', chunk => to.write(chunk))
}

let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
  } else {
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 2000).unref()
  }
  setTimeout(() => process.exit(1), 4000).unref()
}

child.on('error', err => {
  process.stderr.write(`could not start ${command}: ${err.message}\n`)
  process.exit(127)
})
child.on('close', code => process.exit(code ?? 1))
process.stdin.on('end', stop).on('close', stop).on('error', stop).resume()
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop)
