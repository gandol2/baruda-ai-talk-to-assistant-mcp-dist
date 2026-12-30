/**
 * One cloudflared for all channels of this PC. Every channel gets its own lease, which looks like an
 * ordinary Tunnel; the process runs while at least one lease is started.
 */

import type { Tunnel, TunnelStartResult, TunnelStatus } from './types.ts'

export class SharedTunnel {
  private readonly real: Tunnel
  private readonly users = new Set<object>()
  private running: TunnelStartResult | null = null
  private starting: Promise<TunnelStartResult> | null = null
  private stopping: Promise<void> | null = null

  constructor(real: Tunnel) {
    this.real = real
  }

  lease(): Tunnel {
    const me = {}
    let url: string | null = null
    return {
      kind: this.real.kind,
      start: async port => {
        this.users.add(me)
        try {
          const started = await this.start(port)
          url = started.url
          return started
        } catch (err) {
          this.users.delete(me)
          throw err
        }
      },
      stop: async () => {
        url = null
        if (this.users.delete(me) && !this.users.size) await this.stop()
        else await this.stopping
      },
      status: () => this.statusFor(me, url),
    }
  }

  private async start(port: number): Promise<TunnelStartResult> {
    await this.stopping
    if (this.running && this.real.status().state === 'running') return this.running
    this.starting ??= this.real
      .start(port)
      .then(started => (this.running = started))
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  private stop(): Promise<void> {
    this.running = null
    this.stopping ??= Promise.resolve(this.real.stop()).finally(() => {
      this.stopping = null
    })
    return this.stopping
  }

  private statusFor(me: object, url: string | null): TunnelStatus {
    const status = this.real.status()
    if (!this.users.has(me)) return { ...status, state: this.real.kind === 'misconfigured-tunnel' ? status.state : 'stopped', url: null, pid: null, healthy: false }
    // cloudflared died and another session started it again with a new address: this one's address is dead.
    if (url && status.url && status.url !== url) return { ...status, state: 'failed', url: null, healthy: false, error: 'the tunnel was replaced and has a new address' }
    return status
  }
}
