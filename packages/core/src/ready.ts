/**
 * "Is the public address really answering?" — run before the channel hands out an address and a code.
 *
 * Quick Tunnel: the URL is printed by cloudflared long before the outside world can use it: the name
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
 * Named Tunnel: the hostname is already registered in Cloudflare, so steps 1 and 2 are skipped and
 * the public URL is probed directly (system DNS + HTTPS), again requiring our own probe marker.
 *
 * Failures carry the stage they were in and the last error seen there (NXDOMAIN vs DoH unreachable
 * vs tunnel exited), and every wait loop ends cleanly when the AbortSignal fires.
 *
 * Only Node built-ins, so it runs under Node >= 22.18 and Bun.
 */

import { promises as dnsPromises } from 'node:dns'
import { request as httpsRequest } from 'node:https'

/** Response header that carries the probe nonce while a tunnel is being verified. */
export const PROBE_HEADER = 'x-ai-talk-probe'

export type TunnelProgressStage = 'starting' | 'dns' | 'http' | 'ready'

/** Why verification (or the tunnel) stopped, kept structured so callers can explain it in plain words. */
export type VerifyFailureKind = 'dns_nxdomain' | 'dns_doh' | 'named_probe' | 'timeout' | 'tunnel_exit' | 'cancelled'

/** A verification failure that remembers its cause, stage and last error (e.g. NXDOMAIN, DoH unreachable, tunnel exited). */
export class TunnelVerifyError extends Error {
  readonly cause: VerifyFailureKind
  readonly stage: TunnelProgressStage
  readonly lastError: string

  constructor(message: string, cause: VerifyFailureKind, stage: TunnelProgressStage, lastError: string) {
    super(message)
    this.name = 'TunnelVerifyError'
    this.cause = cause
    this.stage = stage
    this.lastError = lastError
  }
}

/**
 * Separate "the tunnel name is not published yet" (NXDOMAIN, a Cloudflare-side delay) from
 * "public/authoritative DNS is blocked or unreachable" (a network/DNS path problem).
 */
export function classifyDnsFailure(lastError: string): VerifyFailureKind {
  const cloudflareDown = /cloudflare DoH unreachable/i.test(lastError)
  const googleDown = /google DoH unreachable/i.test(lastError)
  const authoritativeDown = /authoritative DNS unreachable/i.test(lastError)
  const nxdomain = /NXDOMAIN/i.test(lastError)
  if (cloudflareDown && googleDown) return 'dns_doh'
  if (nxdomain) return 'dns_nxdomain'
  if (cloudflareDown || googleDown || authoritativeDown) return 'dns_doh'
  return 'dns_nxdomain'
}

export interface TunnelProgress {
  stage: TunnelProgressStage
  message: string
  elapsedMs: number
}

export interface TunnelVerifyContext {
  /** Public base URL printed by the tunnel (or AI_TALK_PUBLIC_URL for a Named Tunnel). */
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
  /** 'named-tunnel' → hostname already registered: probe the public URL directly, skipping DNS waits. */
  tunnelKind?: string
  /** Last error of the tunnel process (read when isAlive() is false). */
  tunnelError?: () => string | null
  /** Reports the last error seen at a stage, so a caller that aborts the wait still gets the failing stage and error. */
  note?(stage: TunnelProgressStage, error: string): void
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
  /** Named Tunnel: one request straight to the public hostname; true only for our probe response. */
  probeDirect?: (host: string, port: number, path: string, nonce: string, signal: AbortSignal) => Promise<boolean>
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

interface ProbeOutcome {
  ok: boolean
  error: string
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code
    return code ? `${code}: ${err.message}` : err.message
  }
  return String(err)
}

/** Reject after `ms` or when `signal` aborts, even if `work` itself ignores cancellation. */
function withTimeout<T>(work: Promise<T>, ms: number, signal: AbortSignal, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => done(() => reject(new Error(`${label} cancelled`)))
    const timer = setTimeout(() => done(() => reject(new Error(`${label} timed out after ${ms} ms`))), ms)
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      value => done(() => resolve(value)),
      err => done(() => reject(err)),
    )
  })
}

async function authoritativeServers(signal: AbortSignal): Promise<string[]> {
  if (nameServerCache) return nameServerCache
  // A different name from the tunnel host, so the PC resolver is safe to ask here.
  const ipLists = await withTimeout(
    dnsPromises.resolveNs('trycloudflare.com').then(names => Promise.all(names.map(name => dnsPromises.resolve4(name).catch(() => [] as string[])))),
    4_000,
    signal,
    'authoritative name server lookup',
  )
  const ips = ipLists.flat()
  if (!ips.length) throw new Error('no authoritative name server address')
  nameServerCache = ips
  return ips
}

async function defaultResolveAuthoritative(host: string, signal: AbortSignal): Promise<string[]> {
  const resolver = new dnsPromises.Resolver({ timeout: 2_000, tries: 1 })
  resolver.setServers(await authoritativeServers(signal))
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
  // Own controller chained to the caller's signal: works the same under Node and Bun (no AbortSignal.any).
  const controller = new AbortController()
  const abort = (): void => controller.abort(signal.reason ?? new Error('cancelled'))
  const timer = setTimeout(() => controller.abort(new Error(`DoH ${provider}: no answer within ${REQUEST_TIMEOUT_MS} ms`)), REQUEST_TIMEOUT_MS)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  try {
    const res = await fetch(`${DOH_URLS[provider]}?name=${encodeURIComponent(host)}&type=A`, {
      headers: { accept: 'application/dns-json' },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`DoH ${provider}: HTTP ${res.status}`)
    const body = (await res.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] }
    // 0 = no error, 3 = NXDOMAIN. Anything else (SERVFAIL, REFUSED) is not an answer about the name.
    if (body.Status !== 0 && body.Status !== 3) throw new Error(`DoH ${provider}: status ${body.Status}`)
    return (body.Answer ?? []).filter(a => a.type === 1 && typeof a.data === 'string').map(a => a.data as string)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

/** One HTTPS probe request that must come back with our nonce header. Never hangs past REQUEST_TIMEOUT_MS or signal. */
function probeHttps(
  connectHost: string,
  port: number,
  servername: string,
  hostHeader: string,
  path: string,
  nonce: string,
  signal: AbortSignal,
): Promise<ProbeOutcome> {
  return new Promise(resolve => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (outcome: ProbeOutcome): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      req.destroy()
      resolve(outcome)
    }
    const onAbort = (): void => finish({ ok: false, error: 'request cancelled' })
    const req = httpsRequest(
      { host: connectHost, port, servername, path, method: 'GET', headers: { host: hostHeader }, agent: false },
      res => {
        const ok = res.statusCode === 200 && res.headers[PROBE_HEADER] === nonce
        res.resume()
        finish(ok ? { ok: true, error: '' } : { ok: false, error: `HTTP ${res.statusCode ?? 0} without the probe response` })
      },
    )
    timer = setTimeout(() => finish({ ok: false, error: `no answer within ${REQUEST_TIMEOUT_MS} ms` }), REQUEST_TIMEOUT_MS)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    req.on('error', (err: NodeJS.ErrnoException) => finish({ ok: false, error: err.code || err.message || 'request error' }))
    req.end()
    // Keep TS aware that req is captured by finish().
    void req
  })
}

function defaultProbeDetailed(ip: string, host: string, path: string, nonce: string, signal: AbortSignal): Promise<ProbeOutcome> {
  return probeHttps(ip, 443, host, host, path, nonce, signal)
}

function defaultProbeDirectDetailed(host: string, port: number, path: string, nonce: string, signal: AbortSignal): Promise<ProbeOutcome> {
  const hostHeader = port === 443 ? host : `${host}:${port}`
  return probeHttps(host, port, host, hostHeader, path, nonce, signal)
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
  const probeDetailed = options.probe
    ? async (ip: string, host: string, path: string, nonce: string, signal: AbortSignal): Promise<ProbeOutcome> => {
        const ok = await options.probe!(ip, host, path, nonce, signal)
        return ok ? { ok: true, error: '' } : { ok: false, error: 'probe did not return the expected marker' }
      }
    : defaultProbeDetailed
  const probeDirectDetailed = options.probeDirect
    ? async (host: string, port: number, path: string, nonce: string, signal: AbortSignal): Promise<ProbeOutcome> => {
        const ok = await options.probeDirect!(host, port, path, nonce, signal)
        return ok ? { ok: true, error: '' } : { ok: false, error: 'probe did not return the expected marker' }
      }
    : defaultProbeDirectDetailed
  const intervalMs = options.intervalMs ?? 1_000
  const settleMs = options.settleMs ?? 2_000
  const authoritativeWaitMs = options.authoritativeWaitMs ?? 30_000
  const successes = options.successes ?? 3

  return async context => {
    const { url, probePath, nonce, signal, isAlive, progress } = context
    const parsed = new URL(url)
    const host = parsed.hostname
    const named = context.tunnelKind === 'named-tunnel'
    let stage: TunnelProgressStage = 'starting'
    let lastError = ''

    const note = (message: string): void => {
      if (message === lastError) return
      lastError = message
      if (message) context.note?.(stage, message)
    }

    const abortFailure = (): TunnelVerifyError => {
      const reason = signal.reason
      const text = reason instanceof Error ? reason.message : String(reason ?? 'the check was aborted')
      const timedOut = /not reachable within/i.test(text)
      let cause: VerifyFailureKind
      if (!timedOut) cause = 'cancelled'
      else if (stage === 'dns') cause = classifyDnsFailure(lastError)
      else if (named) cause = 'named_probe'
      else cause = 'timeout'
      const detail = `stage: ${stage}${lastError ? `, last error: ${lastError}` : ''}`
      return new TunnelVerifyError(`${text} (${detail})`, cause, stage, lastError)
    }

    const check = (): void => {
      if (signal.aborted) throw abortFailure()
      if (!isAlive()) {
        const processError = context.tunnelError?.() ?? ''
        const message = `the tunnel process stopped while its address was being checked${processError ? `: ${processError}` : ''}`
        throw new TunnelVerifyError(message, 'tunnel_exit', stage, processError)
      }
    }

    try {
      if (named) {
        // Named Tunnel: hostname is already registered in Cloudflare — probe the public URL directly.
        stage = 'http'
        const port = parsed.port ? Number(parsed.port) : 443
        progress('http', 'waiting for the public address to reach this channel')
        let streak = 0
        for (;;) {
          check()
          const outcome = await probeDirectDetailed(host, port, probePath, nonce, signal).catch(
            (err: unknown): ProbeOutcome => ({ ok: false, error: errorText(err) }),
          )
          check()
          streak = outcome.ok ? streak + 1 : 0
          note(outcome.ok ? '' : outcome.error)
          if (streak >= successes) return
          await pause(intervalMs, signal)
        }
      }

      // 1. authoritative servers
      stage = 'dns'
      let authoritative: string[] = []
      let errors = 0
      const started = Date.now()
      progress('dns', 'waiting for the tunnel name to be published')
      for (;;) {
        check()
        try {
          authoritative = await resolveAuthoritative(host, signal)
          errors = 0
          if (authoritative.length) {
            note('')
            await pause(settleMs, signal)
            break
          }
          note(`authoritative DNS: no A record for ${host} yet (NXDOMAIN)`)
        } catch (err) {
          errors++
          note(`authoritative DNS unreachable: ${errorText(err)}`)
        }
        if (errors >= AUTHORITATIVE_ERRORS || Date.now() - started >= authoritativeWaitMs) break
        await pause(intervalMs, signal)
      }

      // 2. public resolvers
      let addresses: string[] = []
      progress('dns', 'waiting for public DNS resolvers to answer')
      const providers: DohProvider[] = ['cloudflare', 'google']
      for (;;) {
        check()
        const results = await Promise.allSettled([resolveDoh('cloudflare', host, signal), resolveDoh('google', host, signal)])
        const answers: string[][] = []
        const errorsNow: string[] = []
        results.forEach((result, index) => {
          const provider = providers[index]
          if (result.status === 'fulfilled') {
            answers.push(result.value)
            if (!result.value.length) errorsNow.push(`${provider} DoH: no A record for ${host} yet (NXDOMAIN)`)
          } else {
            errorsNow.push(`${provider} DoH unreachable: ${errorText(result.reason)}`)
          }
        })
        if (!answers.length) addresses = authoritative
        else if (answers.every(a => a.length > 0)) addresses = [...new Set(answers.flat())]
        if (addresses.length) {
          note('')
          break
        }
        if (errorsNow.length) note(errorsNow.join('; '))
        await pause(intervalMs, signal)
      }

      // 3. our own server through the public edge
      stage = 'http'
      progress('http', 'waiting for the public address to reach this channel')
      let streak = 0
      for (let attempt = 0; ; attempt++) {
        check()
        const ip = addresses[attempt % addresses.length]
        const outcome = await probeDetailed(ip, host, probePath, nonce, signal).catch(
          (err: unknown): ProbeOutcome => ({ ok: false, error: errorText(err) }),
        )
        check()
        streak = outcome.ok ? streak + 1 : 0
        note(outcome.ok ? '' : outcome.error)
        if (streak >= successes) return
        await pause(intervalMs, signal)
      }
    } catch (err) {
      if (signal.aborted) throw abortFailure()
      throw err
    }
  }
}
