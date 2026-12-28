/**
 * Closes the channel when the user closes the Codex screen (dist #24).
 *
 * Codex 0.180 runs chats in a shared background server. Closing the screen leaves the chat and its MCP
 * servers running for about a minute, and a message arriving in that time was measured to run with
 * nobody watching. Codex does not tell MCP servers whether a screen is attached, so we remember the
 * screen process when the channel opens and check that it is still there.
 */

import { execFile } from 'node:child_process'

export interface Screen {
  pid: number
  startedAt: number
}

/** Subcommands that are not a chat screen. */
const NOT_A_SCREEN = /^(app-server|exec-server|mcp-server|mcp|exec|e|review|queue|remote-control|login|logout|apply|a|plugin|cloud|sandbox|debug|completion|update|features|doctor|help|--help|-h|--version|-V)$/

export function isScreenCommand(commandLine: string): boolean {
  const m = /^\s*(?:"([^"]+)"|(\S+))\s*(\S*)/.exec(commandLine)
  if (!m) return false
  const program = (m[1] ?? m[2]).split(/[\\/]/).pop() ?? ''
  return /^codex(\.exe)?$/i.test(program) && !NOT_A_SCREEN.test(m[3])
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(command, args, { windowsHide: true, timeout: 15_000, maxBuffer: 8 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_err, stdout) => resolve(String(stdout ?? '')))
  })
}

export async function listScreens(platform: NodeJS.Platform = process.platform): Promise<Screen[]> {
  const screens: Screen[] = []
  if (platform === 'win32') {
    const script =
      "Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.CommandLine }"
    for (const line of (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])).split(/\r?\n/)) {
      const m = /^(\d+)\|(\d+)\|(.*)$/.exec(line)
      if (m && isScreenCommand(m[3])) screens.push({ pid: Number(m[1]), startedAt: Number(m[2]) })
    }
  } else {
    for (const line of (await run('ps', ['-axo', 'pid=,lstart=,args='])).split('\n')) {
      const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(line)
      if (m && isScreenCommand(m[3])) screens.push({ pid: Number(m[1]), startedAt: Date.parse(m[2]) })
    }
  }
  return screens
}

/**
 * The screens that may belong to this chat. A chat started right after a screen opened (the id is a
 * UUIDv7, so it carries the time) belongs to that screen; otherwise every open screen stays a candidate.
 */
export function screensOf(threadId: string, screens: Screen[]): Screen[] {
  const created = parseInt(threadId.replace(/-/g, '').slice(0, 12), 16)
  const own = screens.filter(s => created - s.startedAt > -2000 && created - s.startedAt < 60_000).sort((a, b) => b.startedAt - a.startedAt)
  return own.length === 1 ? own : screens
}

export interface ScreenWatchOptions {
  onGone: () => void
  list?: () => Promise<Screen[]>
  isAlive?: (pid: number) => boolean
  everyMs?: number
}

export class ScreenWatch {
  private readonly options: ScreenWatchOptions
  private timer: ReturnType<typeof setInterval> | null = null
  private generation = 0

  constructor(options: ScreenWatchOptions) {
    this.options = options
  }

  /** Returns how many screens are watched; 0 when none was found (an editor extension, for example). */
  async start(threadId: string): Promise<number> {
    this.stop()
    const generation = this.generation
    const mine = screensOf(threadId, await (this.options.list ?? listScreens)())
    if (generation !== this.generation || !mine.length) return 0
    const alive = this.options.isAlive ?? pidAlive
    this.timer = setInterval(() => {
      if (mine.some(s => alive(s.pid))) return
      this.stop()
      this.options.onGone()
    }, this.options.everyMs ?? 1000)
    this.timer.unref?.()
    return mine.length
  }

  stop(): void {
    this.generation++
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
