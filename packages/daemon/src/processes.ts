/** Questions to the operating system about processes. Asked rarely: when a channel opens, and after a crash. */

import { execFile } from 'node:child_process'

function run(command: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(command, args, { windowsHide: true, timeout: 15_000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_err, stdout) => resolve(String(stdout ?? '')))
  })
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The process that started `pid`, or null. */
export async function parentOf(pid: number, platform: NodeJS.Platform = process.platform): Promise<number | null> {
  if (!pid) return null
  const output =
    platform === 'win32'
      ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`])
      : await run('ps', ['-p', String(pid), '-o', 'ppid='])
  // 1: the agent is gone already.
  return Number(output) > 1 ? Number(output) : null
}

/** Start time (ms) and command line of a process, or null. */
export async function describeProcess(pid: number, platform: NodeJS.Platform = process.platform): Promise<{ startedAt: number; commandLine: string } | null> {
  if (platform === 'win32') {
    const script = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ForEach-Object { '{0}|{1}' -f ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.CommandLine }`
    const m = /^(\d+)\|(.*)$/m.exec(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]))
    return m ? { startedAt: Number(m[1]), commandLine: m[2].trim() } : null
  }
  const m = /^\s*(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/m.exec(await run('ps', ['-p', String(pid), '-o', 'lstart=,args=']))
  return m ? { startedAt: Date.parse(m[1]), commandLine: m[2].trim() } : null
}
