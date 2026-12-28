/**
 * "Is the public address really answering?" — run before the channel hands out an address and a code.
 *
 * A Quick Tunnel URL is printed by cloudflared long before the outside world can use it: the name
 * has to be published in DNS first. Asking a caching resolver too early is harmful, because the
 * "no such name" answer is cached and keeps failing after the name exists. So the order is:
 *
 *   1. Ask the authoritative name servers of trycloudflare.com (no cache) until the name exists.
 *      The PC's default resolver is never asked for the tunnel host.
 *   2. Ask two public DoH resolvers. Both must answer with an address, because the assistant may
 *      use either kind of resolver and neither is guaranteed to learn the name first. A provider
 *      that gives no response at all (blocked, timeout) is left out; if both are unreachable, the
 *      authoritative addresses are used.
 *   3. Connect straight to one of those addresses (SNI and Host stay the tunnel host) and require
 *      our own probe marker, which a Cloudflare error page cannot contain. Three successes in a
 *      row, because single successes can come before every edge is ready.
 *
 * Only Node built-ins, so it runs under Node >= 22.18 and Bun.
 */

import { promises as dnsPromises } from 'node:dns'
import { request as httpsRequest } from 'node:https'

/** Response header that carries the probe nonce while a tunnel is being verified. */
export const PROBE_HEADER = 'x-ai-talk-probe'

export type TunnelProgressStage = 'starting' | 'dns' | 'http' | 'ready'

export interface TunnelProgress {
  stage: TunnelProgressStage
  message: string
  elapsedMs: number
}

export interface TunnelVerifyContext {
  /** Public base URL printed by the tunnel. */
  url: string
  /** Path that the channel answers with the probe marker while verifying. */
  probePath: string
  /** Expected value of the PROBE_HEADER response header. */
  nonce: string
  /** Aborted on timeout, close or a newer open. */
  signal: AbortSignal
  /** false once the tunnel process has died. */
  isAlive(): boolean
  progress(stage: TunnelProgressStage, message: string): void
}

/** Resolves when the public address answers; rejects when it cannot be verified or the signal aborts. */
export type TunnelVerifier = (context: TunnelVerifyContext) => Promise<void>

export type DohProvider = 'cloudflare' | 'google'

export interface TunnelVerifierOptions {
  /** Addresses from the authoritative servers; [] = the name is not there yet; throw = servers unreachable. */
  resolveAuthoritative?: (host: string, signal: AbortSignal) => Promise<string[]>
  /** Addresses from a DoH provider; [] = it answered "no such name"; throw = no usable response. */
  resolveDoh?: (provider: DohProvider, host: string, signal: AbortSignal) => Promise<string[]>
  /** One request to `ip` with SNI/Host `host`; true only for our probe response. */
  probe?: (ip: string, host: string, path: string, nonce: string, signal: AbortSignal) => Promise<boolean>
  /** Pause between attempts. Default 1000 ms. */
  intervalMs?: number
  /** Extra pause after the authoritative servers know the name, before DoH is asked. Default 2000 ms. */
  settleMs?: number
  /** Ask DoH anyway after this long without an authoritative answer (port 53 intercepted). Default 30_000 ms. */
  authoritativeWaitMs?: number
  /** Consecutive successful requests required. Default 3. */
  successes?: number
}

const DOH_URLS: Record<DohProvider, string> = {
  cloudflare: 'https://cloudflare-dns.com/dns-query',
  google: 'https://dns.google/resolve',
}
const REQUEST_TIMEOUT_MS = 5_000
/** Consecutive unreachable authoritative queries before giving up on them. */
const AUTHORITATIVE_ERRORS = 3

let nameServerCache: string[] | null = null

async function authoritativeServers(): Promise<string[]> {
  if (nameServerCache) return nameServerCache
  // A different name from the tunnel host, so the PC resolver is safe to ask here.
  const names = await dnsPromises.resolveNs('trycloudflare.com')
  const lists = await Promise.all(names.map(name => dnsPromises.resolve4(name).catch(() => [] as string[])))
  const ips = lists.flat()
  if (!ips.length) throw new Error('no authoritative name server address')
  nameServerCache = ips
  return ips
}

async function defaultResolveAuthoritative(host: string, signal: AbortSignal): Promise<string[]> {
  const resolver = new dnsPromises.Resolver({ timeout: 2_000, tries: 1 })
  resolver.setServers(await authoritativeServers())
  const cancel = (): void => resolver.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await resolver.resolve4(host)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOTFOUND' || code === 'ENODATA') return []
    throw err
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function defaultResolveDoh(provider: DohProvider, host: string, signal: AbortSignal): Promise<string[]> {
  const res = await fetch(`${DOH_URLS[provider]}?name=${encodeURIComponent(host)}&type=A`, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  })
  if (!res.ok) throw new Error(`DoH ${provider}: HTTP ${res.status}`)
  const body = (await res.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] }
  // 0 = no error, 3 = NXDOMAIN. Anything else (SERVFAIL, REFUSED) is not an answer about the name.
  if (body.Status !== 0 && body.Status !== 3) throw new Error(`DoH ${provider}: status ${body.Status}`)
  return (body.Answer ?? []).filter(a => a.type === 1 && typeof a.data === 'string').map(a => a.data as string)
}

function defaultProbe(ip: string, host: string, path: string, nonce: string, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    let done = false
    const finish = (ok: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      req.destroy()
      resolve(ok)
    }
    const abort = (): void => finish(false)
    const req = httpsRequest(
      { host: ip, port: 443, servername: host, path, method: 'GET', headers: { host }, agent: false },
      res => {
        const ok = res.statusCode === 200 && res.headers[PROBE_HEADER] === nonce
        res.resume()
        finish(ok)
      },
    )
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS)
    signal.addEventListener('abort', abort, { once: true })
    req.on('error', () => finish(false))
    req.end()
  })
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    if (signal.aborted) done()
  })
}

export function createTunnelVerifier(options: TunnelVerifierOptions = {}): TunnelVerifier {
  const resolveAuthoritative = options.resolveAuthoritative ?? defaultResolveAuthoritative
  const resolveDoh = options.resolveDoh ?? defaultResolveDoh
  const probe = options.probe ?? defaultProbe
  const intervalMs = options.intervalMs ?? 1_000
  const settleMs = options.settleMs ?? 2_000
  const authoritativeWaitMs = options.authoritativeWaitMs ?? 30_000
  const successes = options.successes ?? 3

  return async ({ url, probePath, nonce, signal, isAlive, progress }) => {
    const host = new URL(url).hostname
    const check = (): void => {
      signal.throwIfAborted()
      if (!isAlive()) throw new Error('the tunnel process stopped while its address was being checked')
    }

    // 1. authoritative servers
    let authoritative: string[] = []
    let errors = 0
    const started = Date.now()
    progress('dns', 'waiting for the tunnel name to be published')
    for (;;) {
      check()
      try {
        authoritative = await resolveAuthoritative(host, signal)
        errors = 0
      } catch {
        errors++
      }
      if (authoritative.length) {
        await pause(settleMs, signal)
        break
      }
      if (errors >= AUTHORITATIVE_ERRORS || Date.now() - started >= authoritativeWaitMs) break
      await pause(intervalMs, signal)
    }

    // 2. public resolvers
    let addresses: string[] = []
    progress('dns', 'waiting for public DNS resolvers to answer')
    for (;;) {
      check()
      const results = await Promise.allSettled([resolveDoh('cloudflare', host, signal), resolveDoh('google', host, signal)])
      const answers = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []))
      if (!answers.length) addresses = authoritative
      else if (answers.every(a => a.length > 0)) addresses = [...new Set(answers.flat())]
      if (addresses.length) break
      await pause(intervalMs, signal)
    }

    // 3. our own server through the public edge
    progress('http', 'waiting for the public address to reach this channel')
    let streak = 0
    for (let attempt = 0; ; attempt++) {
      check()
      const ok = await probe(addresses[attempt % addresses.length], host, probePath, nonce, signal).catch(() => false)
      signal.throwIfAborted()
      streak = ok ? streak + 1 : 0
      if (streak >= successes) return
      await pause(intervalMs, signal)
    }
  }
}
