#!/usr/bin/env bun
/** PermissionRequest hook: lets the assistant know that the user has to answer a question here. Decides nothing. */
import { existsSync, writeFileSync } from 'node:fs'
import { mailFile } from '../mailbox.ts'

try {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session_id?: string; tool_name?: string }
  const file = mailFile(String(input.session_id ?? ''))
  if (file && existsSync(file)) writeFileSync(`${file}.ask`, String(input.tool_name ?? '').slice(0, 120))
} catch {}
