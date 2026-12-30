/**
 * Starts cloudflared as a direct child. An ordinary end of the daemon stops it (exit hook in tunnel.ts).
 * After a killed daemon it may go on, but its port is closed then, so nobody can reach a session through it;
 * the next daemon finds the note left here and stops it.
 */

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { SpawnLike } from '../../core/src/index.ts'
import { describeProcess, isAlive } from './processes.ts'

interface Note {
  pid: number
  startedAt: number
  program: string
}

export function cloudflaredSpawner(noteFile: string, log: (line: string) => void): SpawnLike {
  return (command, args, options) => {
    const child = spawn(command, args, { env: options.env, detached: options.detached === true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    if (child.pid) {
      try {
        mkdirSync(dirname(noteFile), { recursive: true })
        writeFileSync(noteFile, JSON.stringify({ pid: child.pid, startedAt: Date.now(), program: basename(command) } satisfies Note), { mode: 0o600 })
      } catch (err) {
        log(`could not note the cloudflared process: ${err}`)
      }
      child.on('exit', () => {
        if (readNote(noteFile)?.pid === child.pid) rmSync(noteFile, { force: true })
      })
    }
    return child
  }
}

function readNote(file: string): Note | null {
  try {
    const note = JSON.parse(readFileSync(file, 'utf8')) as Note
    return Number.isInteger(note.pid) && note.pid > 1 ? note : null
  } catch {
    return null
  }
}

/** Stops the cloudflared of a daemon that was killed. Another cloudflared on this PC is never touched. */
export async function stopLeftover(noteFile: string, log: (line: string) => void, describe = describeProcess): Promise<void> {
  const note = readNote(noteFile)
  if (note && isAlive(note.pid)) {
    const found = await describe(note.pid)
    // The number may have been given to another process since: name and start time must fit as well.
    if (found && Math.abs(found.startedAt - note.startedAt) < 5_000 && found.commandLine.toLowerCase().includes(note.program.toLowerCase())) {
      log(`stopping cloudflared ${note.pid} left by an earlier run`)
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(note.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      else process.kill(note.pid, 'SIGTERM')
    }
  }
  // A chat may have started a new one meanwhile.
  if (note && readNote(noteFile)?.pid === note.pid) rmSync(noteFile, { force: true })
}
