#!/usr/bin/env bun
/**
 * Updates the installed app:  bun <app>/packages/adapters/update.ts <claude|codex|pi>
 * Runs the installer that is already on this computer; it fetches the current public bundle, registers it
 * again and prints what the user does next. Run after the user agreed, or by AI_TALK_AUTO_UPDATE=1.
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function installerCommand(script: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  return platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]] : ['sh', [script]]
}

export function installerEnv(agent: string, appDir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows PowerShell started below PowerShell 7 would load the wrong modules through PSModulePath.
  const kept = Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath')
  return { ...Object.fromEntries(kept), AI_TALK_AGENT: agent, AI_TALK_HOME: dirname(appDir) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const agent = String(process.argv[2] ?? '')
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  if (!['claude', 'codex', 'pi'].includes(agent)) {
    console.error('usage: update.ts <claude|codex|pi>')
    process.exit(2)
  }
  // The installer replaces app/, so it must not run from there.
  const dir = mkdtempSync(join(tmpdir(), 'ai-talk-update-'))
  const name = process.platform === 'win32' ? 'install.ps1' : 'install.sh'
  let status = 1
  try {
    copyFileSync(join(appDir, name), join(dir, name))
    const [command, args] = installerCommand(join(dir, name))
    const done = spawnSync(command, args, { cwd: dirname(appDir), env: installerEnv(agent, appDir, process.env), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
    if (done.error) console.error(`ai-talk: ${done.error.message}`)
    status = done.status ?? 1
  } catch (err) {
    console.error(`ai-talk: ${err instanceof Error ? err.message : err}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  process.exit(status)
}
