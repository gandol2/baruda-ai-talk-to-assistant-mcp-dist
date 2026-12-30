/**
 * Small in-memory inbox used by the pull-style adapters (Codex CLI / Pi Agent MCP polling):
 * inbound channel messages queue here until the coding agent asks for the next one.
 */

export class MessageInbox<T> {
  private items: T[] = []
  private waiters: ((item: T | null) => void)[] = []
  private closed = false

  push(item: T): boolean {
    if (this.closed) return false
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter(item)
      return true
    }
    this.items.push(item)
    if (this.items.length > 200) this.items.shift()
    return true
  }

  /** Returns an item that could not be delivered: it is the next one again. */
  putBack(item: T): void {
    if (!this.closed) this.items.unshift(item)
  }

  size(): number {
    return this.items.length
  }

  take(): T | null {
    return this.items.shift() ?? null
  }

  /** Wait for the next item, up to timeoutMs. Resolves null on timeout or when the inbox is closed. */
  wait(timeoutMs: number): Promise<T | null> {
    const queued = this.take()
    if (queued !== null) return Promise.resolve(queued)
    if (this.closed) return Promise.resolve(null)
    return new Promise<T | null>(resolve => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const waiter = (item: T | null): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(item)
      }
      this.waiters.push(waiter)
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        const idx = this.waiters.indexOf(waiter)
        if (idx >= 0) this.waiters.splice(idx, 1)
        resolve(null)
      }, Math.max(0, timeoutMs))
    })
  }

  /** Drop queued items (their connection is gone). Callers already waiting keep waiting. */
  clear(): void {
    this.items = []
  }

  close(): void {
    this.closed = true
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w(null)
  }
}
