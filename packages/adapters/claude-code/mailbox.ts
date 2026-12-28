/**
 * Small files that let the plugin's hooks and the channel server of the same chat find each other.
 *
 * An ordinary Claude Code session cannot be reached by an MCP server. A hook with `asyncRewake`
 * can start a turn when it exits with code 2, also while the session is idle (measured on 2.1.358).
 * hooks/wait.ts is that hook: it watches the state file written here by the server (dist #23).
 * The files never contain message text, addresses, codes or keys.
 */
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface MailState {
  /** Channel server process; the state is void when it is gone. */
  pid: number
  /** Goes up with every message and every new connection. */
  newest: number
  unread: number
}

/** State file of a chat, or '' when the id is not a session id. */
export function mailFile(sessionId: string): string {
  if (!UUID.test(sessionId)) return ''
  const base =
    process.env.CLAUDE_PLUGIN_DATA || join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'channels', 'ai-talk')
  return join(base, 'mailbox', `${sessionId.toLowerCase()}.json`)
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function writeState(file: string, state: MailState): void {
  mkdirSync(join(file, '..'), { recursive: true })
  const temp = `${file}.${state.pid}.tmp`
  writeFileSync(temp, JSON.stringify(state))
  renameSync(temp, file)
}

/** null when the channel is closed or its server is gone. */
export function readState(file: string): MailState | null {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8')) as MailState
    return isAlive(state.pid) ? state : null
  } catch {
    return null
  }
}

/** Remove what killed sessions left behind. Files of running chats are kept. */
export function sweep(): void {
  try {
    const dir = join(mailFile('00000000-0000-0000-0000-000000000000'), '..')
    for (const name of readdirSync(dir)) {
      const file = join(dir, name)
      if (name.endsWith('.json') && !readState(file)) removeState(file)
      if (name.endsWith('.wait') && !isAlive(readNumber(file))) rmSync(file, { force: true })
    }
  } catch {}
}

export function removeState(file: string): void {
  for (const f of [file, `${file}.seen`, `${file}.ask`]) rmSync(f, { force: true })
}

export function readNumber(file: string): number {
  try {
    return Number(readFileSync(file, 'utf8')) || 0
  } catch {
    return 0
  }
}

/** One waiting hook per chat. Returns false when another one is already waiting. */
export function takeLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx')
      writeFileSync(fd, String(process.pid))
      closeSync(fd)
      return true
    } catch {
      if (isAlive(readNumber(lock))) return false
      rmSync(lock, { force: true })
    }
  }
  return false
}
