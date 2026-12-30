/**
 * The Pi side of a channel that lives in the shared daemon: ordered requests and the event long poll.
 * Nothing listens inside the Pi process.
 */

import { daemonRequest, ensureDaemon } from '../../../core/src/daemon-client.ts'

export interface DaemonApi {
  ensure(): Promise<void>
  request<T>(method: string, path: string, body?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>
}

export type PiEvent =
  | { n: number; type: 'message'; id: string; text: string }
  | { n: number; type: 'connected' | 'reset' | 'closed' }

export function sharedDaemon(env: NodeJS.ProcessEnv): DaemonApi {
  return {
    ensure: () => ensureDaemon({ env }),
    request: (method, path, body, options) => daemonRequest(method, path, body, { ...options, env }),
  }
}

/**
 * Requests that must arrive in the order they were made (a last reply before the close, a close before
 * the next open). A failed one resolves to null: the caller decides whether the user has to know.
 */
export function inOrder(daemon: DaemonApi): {
  send<T>(path: string, body: unknown): Promise<T | null>
  idle(): Promise<unknown>
} {
  let last: Promise<unknown> = Promise.resolve()
  return {
    send<T>(path: string, body: unknown): Promise<T | null> {
      const next = last.then(() => daemon.request<T>('POST', path, body, { timeoutMs: 10_000 })).catch(() => null)
      last = next
      return next
    },
    idle: () => last,
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })

/** Reads events until aborted. `onLost`: the daemon forgot the session, or did not answer for too long. */
export async function listen(options: {
  daemon: DaemonApi
  id: string
  signal: AbortSignal
  retryMs: number
  lostMs: number
  onEvent: (event: PiEvent) => void
  onLost: () => void
}): Promise<void> {
  const { daemon, signal } = options
  let after = 0
  let failingSince: number | null = null
  while (!signal.aborted) {
    try {
      const path = `/pi/events?id=${encodeURIComponent(options.id)}&after=${after}&wait=50`
      const answer = await daemon.request<{ events: PiEvent[]; last: number }>('GET', path, undefined, { signal, timeoutMs: 65_000 })
      if (signal.aborted) return
      failingSince = null
      // Numbering that went backwards is a new channel: read it from the start.
      after = answer.last < after ? 0 : answer.last
      for (const event of answer.events) {
        if (signal.aborted) return
        // One event that cannot be handled must not end the loop.
        try {
          options.onEvent(event)
        } catch {}
      }
    } catch (err) {
      if (signal.aborted) return
      failingSince ??= Date.now()
      if ((err as { status?: number }).status === 404 || Date.now() - failingSince >= options.lostMs) return options.onLost()
      await pause(options.retryMs, signal)
    }
  }
}
