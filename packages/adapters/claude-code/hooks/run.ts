#!/usr/bin/env bun
/** The same as run.sh, for a PC without Git Bash (hooks.bun.json). */

import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { controlKey, controlPort, ensureDaemon, KEY_HEADER, MARKER, runtimeFile } from '../../../core/src/daemon-client.ts'
import { decide, hookOutput } from './decide.ts'

const name = process.argv[2] ?? ''
const chunks: Buffer[] = []
for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
const input = Buffer.concat(chunks)

function call(seconds: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: controlPort(), path: `/claude/${name}`, method: 'POST', agent: false, headers: { [KEY_HEADER]: controlKey() } },
      res => {
        const parts: Buffer[] = []
        res.on('data', part => parts.push(part as Buffer))
        res.on('error', reject)
        res.on('end', () => ((res.statusCode ?? 500) < 300 ? resolve({ status: res.statusCode!, text: Buffer.concat(parts).toString('utf8') }) : reject(new Error(String(res.statusCode)))))
      },
    )
    req.setTimeout(seconds * 1000, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(Buffer.concat([Buffer.from(`${process.env.CLAUDE_PROJECT_DIR ?? ''}\n`), input]))
  })
}

async function main(): Promise<number> {
  const running = existsSync(runtimeFile(MARKER))
  if (name === 'guard') {
    let answer = running ? await call(10).catch(() => null) : null
    if (!answer && input.includes('ai-talk__')) answer = await ensureDaemon().then(() => call(10)).catch(() => null)
    if (answer) process.stdout.write(answer.text)
    else {
      const decision = decide(JSON.parse(input.toString('utf8')))
      if (decision) process.stdout.write(hookOutput(decision))
    }
  } else if (!running) return 0
  else if (name === 'start') process.stdout.write((await call(8)).text)
  else if (name === 'wait') {
    for (;;) {
      const answer = await call(70)
      if (answer.status === 202) continue
      if (answer.status !== 200) return 0
      process.stderr.write(answer.text)
      return 2
    }
  } else await call(8)
  return 0
}

process.exitCode = await main().catch(() => 0)
