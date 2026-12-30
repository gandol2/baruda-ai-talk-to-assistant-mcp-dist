#!/usr/bin/env bun
/**
 * Registers ai-talk in Codex's config.toml:  bun <app>/packages/adapters/codex-cli/src/setup.ts
 * Replaces an earlier ai-talk entry, keeps everything else as it is, and puts the old file back when
 * Codex cannot read the result. `--remove` only takes the entry out.
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexConfigPath, codexEntry, codexMcpConfigSnippet, type CodexEntry } from './config.ts'
import { resolveCodexCommand } from './wake.ts'

const TABLE_RE = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/
const OWN_RE = /^mcp_servers\s*\.\s*(?:ai-talk|"ai-talk"|'ai-talk')\s*(?:\.|$)/
const OWN_COMMENTS = ['# ai-talk — remote assistant channel', '# channel_on asks you every time']

/** config.toml without any [mcp_servers.ai-talk…] table (and our own comment lines). */
export function withoutAiTalk(toml: string): string {
  let own = false
  let multiline = ''
  const kept: string[] = []
  for (const line of toml.replace(/\r\n/g, '\n').split('\n')) {
    // A "[...]" line inside a multi-line string is text, not a table header.
    const table = multiline ? null : TABLE_RE.exec(line)
    if (table) own = OWN_RE.test(table[1])
    for (const quote of multiline ? [multiline] : ['"""', "'''"]) {
      if ((line.split(quote).length - 1) % 2 === 1) {
        multiline = multiline ? '' : quote
        break
      }
    }
    if (!own && !OWN_COMMENTS.some(c => line.startsWith(c))) kept.push(line)
  }
  return kept.join('\n').trimEnd()
}

export function hasAiTalk(toml: string): boolean {
  return withoutAiTalk(toml) !== toml.replace(/\r\n/g, '\n').trimEnd()
}

export function withAiTalk(toml: string, entry: CodexEntry): string {
  const rest = withoutAiTalk(toml)
  return `${rest ? `${rest}\n\n` : ''}${codexMcpConfigSnippet(entry)}\n`
}

/** Without an entry it only takes ai-talk out. */
export function setup(options: { file: string; entry?: CodexEntry; check: () => boolean }): { changed: boolean; backup: string | null } {
  const { file, entry, check } = options
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null
  const text = before ?? ''
  const crlf = text.includes('\r\n')
  let after = entry ? withAiTalk(text, entry) : withoutAiTalk(text) + '\n'
  if (!entry && !hasAiTalk(text)) return { changed: false, backup: null }
  if (crlf) after = after.replace(/\n/g, '\r\n')
  if (after === text) return { changed: false, backup: null }
  if (before !== null && !check()) throw new Error('Codex cannot read the current config.toml. Fix it first; nothing was changed.')
  const backup = before === null ? null : `${file}.bak-ai-talk`
  if (backup) copyFileSync(file, backup)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, after)
  if (!check()) {
    writeFileSync(file, text)
    throw new Error('Codex could not read the new config.toml, so the previous one was put back.')
  }
  return { changed: true, backup }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const remove = process.argv.includes('--remove')
    const file = codexConfigPath()
    const { command, prefix } = resolveCodexCommand()
    // Never print this output: it contains the servers' environment settings.
    const check = (): boolean => spawnSync(command, [...prefix, 'mcp', 'list'], { stdio: 'ignore', windowsHide: true, timeout: 30_000 }).status === 0
    const result = setup({ file, entry: remove ? undefined : codexEntry(), check })
    console.log(result.changed ? `ai-talk: ${remove ? 'removed from' : 'registered in'} ${file}` : `ai-talk: nothing to change in ${file}`)
    if (result.backup) console.log(`ai-talk: previous file saved as ${result.backup}`)
    if (!remove) console.log('Next: close Codex, open it again in your project folder and type:  비서 연결해 줘   (or: connect my assistant)')
  } catch (err) {
    console.error(`ai-talk: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
}
