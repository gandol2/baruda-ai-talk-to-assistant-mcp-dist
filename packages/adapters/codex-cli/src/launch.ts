/**
 * Codex MCP entry: `bun --no-env-file --config=<adapter>/bunfig.toml <adapter>/src/launch.ts`.
 *
 * Codex starts stdio MCP servers with the session's work folder as cwd. `bun run --cwd <adapter>`
 * threw that away (every session was named "codex-cli"), so this file is run by absolute path and
 * does the first-run dependency install itself, with cwd changed for the install only.
 *
 * stdout carries JSON-RPC only: the install output goes to stderr. Only Node built-ins may be
 * imported here (the dependencies may not exist yet).
 *
 * Under Bun the server runs in a second process: a process that started without node_modules cannot
 * resolve packages installed afterwards.
 */

import { spawn, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const adapterDir = dirname(dirname(fileURLToPath(import.meta.url)))

if (process.versions.bun) {
  const installed = spawnSync(process.execPath, ['install', '--no-summary'], { cwd: adapterDir, stdio: ['ignore', 2, 2], windowsHide: true })
  if (installed.status !== 0) {
    process.stderr.write('ai-talk codex: dependency install failed\n')
    process.exit(1)
  }
  const args = ['--no-env-file', `--config=${join(adapterDir, 'bunfig.toml')}`, join(adapterDir, 'src', 'server.ts')]
  // Same cwd (the work folder) and the same pipes: the server sees Codex closing stdin itself.
  const server = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true })
  server.on('error', err => {
    process.stderr.write(`ai-talk codex: could not start the server: ${err.message}\n`)
    process.exit(1)
  })
  server.on('exit', code => process.exit(code ?? 1))
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void server.kill(signal))
} else {
  // The tests run this file with Node, where the dependencies are already installed.
  await import('./server.ts')
}
