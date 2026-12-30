#!/usr/bin/env bun
/** PreToolUse fallback: the same decision as decide.ts makes in the daemon, for the time it is not running. */

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array | string))
  return Buffer.concat(chunks).toString('utf8')
}

// process.exit 를 부르지 않고 끝까지 간다(Windows 의 Node 에서 stdin 을 읽은 뒤 exit 하면 libuv 단언 실패가 난 적이 있다).
let input: unknown = null
try {
  input = JSON.parse(await readStdin())
} catch {}
if (input && typeof input === 'object') {
  try {
    // 동적 import: 판정 모듈을 못 읽어도 훅이 죽어 조용히 통과되지 않고 사용자에게 묻는다.
    const { decide, hookOutput } = await import('./decide.ts')
    const decision = decide(input)
    if (decision) console.log(hookOutput(decision))
  } catch {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: 'ai-talk guard could not check this command. Approve it only if it publishes nothing outside this machine.',
        },
      }),
    )
  }
}
