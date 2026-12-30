/**
 * Local HTTP server (127.0.0.1 only) that feeds incoming requests into the Channel core.
 * Only loopback is bound — the public side is the tunnel.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { HINTS } from './channel.ts'
import type { Channel } from './channel.ts'
import type { CoreRequest, CoreResponse } from './types.ts'

const MAX_BODY_BYTES = 1024 * 1024

export interface ChannelHttpServerOptions {
  host?: string
  /** 0 = pick a free port (the actual port is returned by start()). */
  port?: number
}

/** What the server needs: one channel, or a ChannelGate that spreads requests over several. */
export type RequestTarget = Pick<Channel, 'handle' | 'setPort'>

export class ChannelHttpServer {
  private readonly channel: RequestTarget
  private readonly host: string
  private readonly requestedPortValue: number
  private server: Server | null = null
  private boundPort = 0

  constructor(channel: RequestTarget, options: ChannelHttpServerOptions = {}) {
    this.channel = channel
    this.host = options.host ?? '127.0.0.1'
    this.requestedPortValue = options.port ?? 0
  }

  /** Bound port, or 0 while not listening. */
  get port(): number {
    return this.boundPort
  }

  /** True while the HTTP server is listening (lazy binding: false until start() succeeds). */
  get isBound(): boolean {
    return this.server !== null
  }

  /** Port requested at construction (0 = pick any free port). */
  get requestedPort(): number {
    return this.requestedPortValue
  }

  get hostName(): string {
    return this.host
  }

  start(): Promise<{ host: string; port: number }> {
    if (this.server) return Promise.resolve({ host: this.host, port: this.boundPort })
    const server = createServer((req, res) => {
      void this.dispatch(req, res)
    })
    // Long polling (/events?wait=25..50) must not be cut by the server timeouts.
    server.requestTimeout = 0
    server.headersTimeout = 60_000
    server.keepAliveTimeout = 5_000
    this.server = server

    return new Promise((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListening)
        this.server = null
        try {
          server.close()
        } catch {}
        reject(err)
      }
      const onListening = (): void => {
        server.off('error', onError)
        const addr = server.address() as AddressInfo
        this.boundPort = addr.port
        this.channel.setPort(addr.port)
        resolve({ host: this.host, port: addr.port })
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.requestedPortValue, this.host)
    })
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const headers: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(req.headers)) {
        headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
      }
      const coreReq: CoreRequest = {
        method: req.method ?? 'GET',
        pathname: url.pathname,
        query: url.searchParams,
        headers,
        bodyText: async (): Promise<string> => {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
            size += buf.length
            if (size > MAX_BODY_BYTES) throw new Error('request body too large')
            chunks.push(buf)
          }
          return Buffer.concat(chunks).toString('utf8')
        },
      }
      const out: CoreResponse = await this.channel.handle(coreReq)
      if (res.writableEnded || res.destroyed) return
      res.writeHead(out.status, out.headers)
      res.end(out.body)
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ error: 'internal error', retry: false, hint: HINTS.internal }))
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }

  stop(): Promise<void> {
    const server = this.server
    if (!server) return Promise.resolve()
    this.server = null
    this.boundPort = 0
    return new Promise(resolve => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(force)
        resolve()
      }
      const force = setTimeout(finish, 1_000)
      server.close(() => finish())
      // Drop keep-alive sockets and any pending long-poll connections right away.
      const maybeCloseAll = (server as unknown as { closeAllConnections?: () => void }).closeAllConnections
      if (typeof maybeCloseAll === 'function') {
        try {
          maybeCloseAll.call(server)
        } catch {}
      }
    })
  }
}
