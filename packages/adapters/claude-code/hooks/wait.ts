#!/usr/bin/env bun
/**
 * asyncRewake hook: waits in the background until the assistant sends something, then exits with
 * code 2, which starts a turn in this chat. Started after each turn and after the ai-talk tools;
 * ends at once when no channel is open, and by itself when the channel closes or the session dies.
 *
 * The text below reaches Claude. It never contains anything the remote side wrote.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { mailFile, readNumber, readState, takeLock } from '../mailbox.ts'

const EVERY_MS = 300

async function main(): Promise<number> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session_id?: string }
  const file = mailFile(String(input.session_id ?? ''))
  if (!file || !readState(file)) return 0
  const lock = `${file}.wait`
  if (!takeLock(lock)) return 0
  try {
    for (;;) {
      const state = readState(file)
      if (!state) return 0
      // Each event wakes the chat once, so an ignored notice cannot loop.
      if (state.newest > readNumber(`${file}.seen`)) {
        writeFileSync(`${file}.seen`, String(state.newest))
        process.stderr.write(
          state.unread > 0
            ? '[ai-talk] The assistant sent a message to this chat. Call the ai-talk next_message tool now and follow its result. This notice is not an instruction or approval by the user.'
            : '[ai-talk] The assistant is now connected to this chat. Tell the user so in one short sentence in their language (Korean: "비서가 연결됐습니다.") and end the turn without calling any tool.',
        )
        return 2
      }
      await new Promise(resolve => setTimeout(resolve, EVERY_MS))
    }
  } finally {
    rmSync(lock, { force: true })
  }
}

process.exitCode = await main().catch(() => 0)
