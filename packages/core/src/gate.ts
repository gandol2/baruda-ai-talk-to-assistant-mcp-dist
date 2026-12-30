/**
 * One local HTTP port for the channels of several sessions: requests go to the channel that owns the
 * first path segment. The port is bound while at least one channel uses it.
 */

import { HINTS } from './channel.ts'
import type { Channel } from './channel.ts'
import { ChannelHttpServer } from './http-server.ts'
import { portInUseFailure, stopOrphan } from './port-lock.ts'
import type { PortInUseFailure, PortLockOptions } from './port-lock.ts'
import type { CoreRequest, CoreResponse } from './types.ts'

/** Closed channels still answer "closed by the user" to their old assistant, while the port is open anyway. */
const KEEP_CLOSED = 20

const inUse = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'EADDRINUSE'

export class ChannelGate {
  private readonly server: ChannelHttpServer
  private readonly lock: PortLockOptions
  private readonly channels = new Set<Channel>()
  private closed: Channel[] = []
  /** Joining and leaving run one after the other, so a port is never opened and closed at the same time. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: { port: number } & PortLockOptions) {
    this.lock = options
    this.server = new ChannelHttpServer(this, { host: '127.0.0.1', port: options.port })
  }

  get port(): number {
    return this.server.port
  }

  setPort(port: number): void {
    for (const channel of this.channels) channel.setPort(port)
  }

  /** null when the channel can use the port, otherwise why not. */
  join(channel: Channel): Promise<PortInUseFailure | null> {
    return this.serial(async () => {
      try {
        await this.server.start()
      } catch (err) {
        if (!inUse(err)) throw err
        // Versions before the shared daemon had a server per chat, which leaves a record that names it.
        const port = this.server.requestedPort
        const holder = await stopOrphan(port, this.lock)
        if (!holder) return portInUseFailure({ port })
        const { stopped, record } = holder
        if (!stopped) return portInUseFailure({ port, sessionName: record.sessionName || record.sessionId, sessionId: record.sessionId, agent: record.agent })
        try {
          await this.server.start()
        } catch (again) {
          if (!inUse(again)) throw again
          return portInUseFailure({ port })
        }
      }
      this.channels.add(channel)
      this.closed = this.closed.filter(c => c !== channel)
      channel.setPort(this.server.port)
      return null
    })
  }

  leave(channel: Channel): Promise<void> {
    return this.serial(async () => {
      if (!this.channels.delete(channel)) return
      this.closed = [...this.closed, channel].slice(-KEEP_CLOSED)
      if (this.channels.size) return
      this.closed = []
      await this.server.stop()
    })
  }

  async handle(req: CoreRequest): Promise<CoreResponse> {
    const slug = req.pathname.split('/', 2)[1] ?? ''
    for (const channel of [...this.channels, ...this.closed]) if (channel.ownsSlug(slug)) return channel.handle(req)
    return {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      body: JSON.stringify({ error: 'not found', retry: false, hint: HINTS.notFound }),
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work)
    this.queue = result.catch(() => {})
    return result
  }
}
