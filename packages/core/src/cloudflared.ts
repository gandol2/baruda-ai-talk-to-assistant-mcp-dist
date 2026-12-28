/**
 * cloudflared resolution and automatic installation.
 *
 * Users of ai-talk only need Claude Code / Codex CLI / Pi Agent and Bun — they may not have
 * cloudflared installed. Resolution order:
 *   1. explicit override             (options.overridePath or env CLOUDFLARED_PATH)
 *   2. `cloudflared` already on PATH
 *   3. previously downloaded binary  (~/.ai-talk-to-assistant-mcp/bin/cloudflared
 *                                     or %LOCALAPPDATA%\ai-talk-to-assistant-mcp\bin\cloudflared.exe)
 *   4. auto-install (default): download the official binary from GitHub Releases
 *      (cloudflare/cloudflared), verify its SHA256, write it atomically and chmod 0755.
 *
 * Verified 2026-12-28 against the GitHub Releases API for cloudflare/cloudflared (tag 2026.12.2):
 *  - assets: cloudflared-linux-amd64, cloudflared-linux-arm64, cloudflared-windows-amd64.exe,
 *    cloudflared-darwin-amd64.tgz, cloudflared-darwin-arm64.tgz  (no windows arm64 asset)
 *  - each asset carries `digest: "sha256:<hex>"` in the API metadata. This is the primary
 *    checksum source: the "SHA256 Checksums" block in the release notes body was stale for
 *    cloudflared-darwin-arm64.tgz (body fc141a98… vs actual asset 9a01239d…), while the API
 *    `digest` matched the downloaded bytes. The release-notes checksums are only a fallback.
 *  - the darwin assets are .tgz archives containing a single `cloudflared` executable at the root.
 *
 * Everything is injectable (fetcher, runFn, env, platform, arch, installDir) so unit tests cover
 * PATH / cache / download / checksum mismatch / unsupported platform without touching the network.
 */

import { spawnSync } from 'node:child_process'
import { createHash, randomBytes as cryptoRandomBytes, timingSafeEqual } from 'node:crypto'
import { accessSync, chmodSync, constants as fsConstants, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir as osHomedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const CLOUDFLARED_RELEASES_LATEST_API = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest'
export const CLOUDFLARED_DOWNLOAD_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download'

const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024
const MIN_DOWNLOAD_BYTES = 1024
const EXECUTABLE_DIR_NAME = 'ai-talk-to-assistant-mcp'

export class CloudflaredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CloudflaredError'
  }
}

export interface CloudflaredTarget {
  os: 'win32' | 'darwin' | 'linux'
  arch: 'x64' | 'arm64'
  /** GitHub release asset file name. */
  asset: string
  archive: 'raw' | 'tgz'
  /** Name of the executable inside the install dir. */
  binaryName: string
}

export const SUPPORTED_CLOUDFLARED_TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'] as const

/** Map platform/arch to the exact GitHub release asset (verified against the cloudflare/cloudflared release API). */
export function resolveCloudflaredAsset(platform: string, arch: string): CloudflaredTarget | null {
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') return null
  if (arch !== 'x64' && arch !== 'arm64') return null
  const os = platform as CloudflaredTarget['os']
  const a = arch as CloudflaredTarget['arch']
  if (os === 'win32') {
    if (a !== 'x64') return null // no cloudflared-windows-arm64 asset exists in the official releases
    return { os, arch: a, asset: 'cloudflared-windows-amd64.exe', archive: 'raw', binaryName: 'cloudflared.exe' }
  }
  if (os === 'darwin') {
    return {
      os,
      arch: a,
      asset: a === 'x64' ? 'cloudflared-darwin-amd64.tgz' : 'cloudflared-darwin-arm64.tgz',
      archive: 'tgz',
      binaryName: 'cloudflared',
    }
  }
  return {
    os,
    arch: a,
    asset: a === 'x64' ? 'cloudflared-linux-amd64' : 'cloudflared-linux-arm64',
    archive: 'raw',
    binaryName: 'cloudflared',
  }
}

/**
 * User-local ai-talk home (admin-free). Defaults and overrides (settled 2026-12-28):
 *   Windows       %LOCALAPPDATA%\ai-talk-to-assistant-mcp\
 *   macOS / Linux ~/.ai-talk-to-assistant-mcp/
 *   AI_TALK_HOME  overrides both.
 */
export function defaultAiTalkHome(platform: NodeJS.Platform | string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (env.AI_TALK_HOME) return env.AI_TALK_HOME
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || join(env.USERPROFILE || osHomedir(), 'AppData', 'Local')
    return join(base, EXECUTABLE_DIR_NAME)
  }
  const home = env.HOME || osHomedir()
  return join(home, `.${EXECUTABLE_DIR_NAME}`)
}

/** Directory that holds the downloaded cloudflared binary: <ai-talk home>/bin. */
export function defaultCloudflaredInstallDir(platform: NodeJS.Platform | string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultAiTalkHome(platform, env), 'bin')
}

export type CloudflaredSource = 'override' | 'path' | 'cache' | 'download'

export interface CloudflaredResolution {
  path: string
  source: CloudflaredSource
  version: string | null
}

export interface CloudflaredLookupOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform | string
  /** Explicit override (wins over env CLOUDFLARED_PATH). */
  overridePath?: string
  installDir?: string
}

export interface EnsureCloudflaredOptions extends CloudflaredLookupOptions {
  arch?: string
  /** Download and install when missing. Default true. */
  autoInstall?: boolean
  /** Install even when no SHA256 checksum can be obtained (default false — fail closed). */
  allowUnverified?: boolean
  metadataTimeoutMs?: number
  downloadTimeoutMs?: number
  fetcher?: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>
  runFn?: (command: string, args: string[], options?: { cwd?: string }) => { status: number | null; stdout: string; stderr: string }
  /** Run `<binary> --version` after installing. Default true. */
  verifyRun?: boolean
  log?: (line: string) => void
}

interface ReleaseAssetMeta {
  name?: string
  size?: number
  digest?: string | null
  browser_download_url?: string
}

interface ReleaseMeta {
  tag_name?: string
  body?: string
  assets?: ReleaseAssetMeta[]
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform | string): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (platform === 'win32') return true
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Sync lookup only: override → PATH → cached binary. Returns null when nothing is found; throws when the override is broken. */
export function resolveCloudflaredBinary(options: CloudflaredLookupOptions = {}): CloudflaredResolution | null {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform

  const override = options.overridePath ?? env.CLOUDFLARED_PATH
  if (override) {
    if (isExecutableFile(override, platform)) return { path: override, source: 'override', version: null }
    throw new CloudflaredError(`CLOUDFLARED_PATH is set to "${override}", but no executable file exists there. Fix the path or unset it.`)
  }

  const exeName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  const pathValue = env.PATH ?? (env as Record<string, string | undefined>).Path ?? ''
  const dirs = pathValue.split(platform === 'win32' ? ';' : delimiter).filter(d => d.length > 0)
  for (const dir of dirs) {
    const candidate = join(dir, exeName)
    if (isExecutableFile(candidate, platform)) return { path: candidate, source: 'path', version: null }
  }

  const installDir = options.installDir ?? defaultCloudflaredInstallDir(platform, env)
  const cached = join(installDir, exeName)
  if (isExecutableFile(cached, platform)) return { path: cached, source: 'cache', version: null }

  return null
}

/** Parse the "SHA256 Checksums:" block of the cloudflared release notes. */
export function parseReleaseChecksums(body: string | undefined): Record<string, string> {
  const map: Record<string, string> = {}
  if (!body) return map
  const re = /^([A-Za-z0-9][A-Za-z0-9._-]*):\s*([0-9a-fA-F]{64})\s*$/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    map[m[1]] = m[2].toLowerCase()
  }
  return map
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a.toLowerCase())
  const y = Buffer.from(b.toLowerCase())
  return x.length === y.length && x.length === 64 && timingSafeEqual(x, y)
}

const defaultRunFn: NonNullable<EnsureCloudflaredOptions['runFn']> = (command, args) => {
  const r = spawnSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString() : '',
    stderr: r.stderr ? r.stderr.toString() : '',
  }
}

const defaultFetcher: NonNullable<EnsureCloudflaredOptions['fetcher']> = (url, init) => fetch(url, init)

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause
    return cause instanceof Error ? `${err.message} (${cause.message})` : err.message
  }
  return String(err)
}

/**
 * Make sure a usable cloudflared binary is available: override → PATH → cache → (auto-)download.
 * Returns null only when nothing was found and autoInstall is false.
 */
export async function ensureCloudflared(options: EnsureCloudflaredOptions = {}): Promise<CloudflaredResolution | null> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const log = options.log ?? (() => {})

  const found = resolveCloudflaredBinary(options)
  if (found) return found

  const autoInstall = options.autoInstall ?? env.AI_TALK_CLOUDFLARED_AUTO_INSTALL !== '0'
  if (!autoInstall) return null

  const target = resolveCloudflaredAsset(platform, arch)
  if (!target) {
    throw new CloudflaredError(
      `cloudflared cannot be installed automatically on ${platform}/${arch}. ` +
        `Supported targets: ${SUPPORTED_CLOUDFLARED_TARGETS.join(', ')}. ` +
        `Install cloudflared manually and set CLOUDFLARED_PATH to its path.`,
    )
  }

  const fetcher = options.fetcher ?? defaultFetcher
  const runFn = options.runFn ?? defaultRunFn
  const allowUnverified = options.allowUnverified ?? env.AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED === '1'
  const metadataTimeoutMs = options.metadataTimeoutMs ?? 30_000
  const downloadTimeoutMs = options.downloadTimeoutMs ?? 300_000
  const installDir = options.installDir ?? defaultCloudflaredInstallDir(platform, env)
  const finalPath = join(installDir, target.binaryName)

  // 1. Release metadata from the GitHub API (assets + digests).
  log(`cloudflared를 찾지 못해 자동 설치를 시작합니다 (${platform}/${arch}, ${target.asset}).`)
  let meta: ReleaseMeta
  try {
    const res = await fetcher(CLOUDFLARED_RELEASES_LATEST_API, {
      signal: AbortSignal.timeout(metadataTimeoutMs),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ai-talk-to-assistant-mcp' },
    })
    if (!res.ok) {
      throw new CloudflaredError(
        `cloudflared 자동 설치 실패: GitHub 릴리스 정보를 가져오지 못했습니다 (HTTP ${res.status}). ` +
          `잠시 뒤 다시 시도하거나, https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ 에서 직접 설치하고 CLOUDFLARED_PATH 를 지정하세요.`,
      )
    }
    meta = (await res.json()) as ReleaseMeta
  } catch (err) {
    if (err instanceof CloudflaredError) throw err
    throw new CloudflaredError(`cloudflared 자동 설치 실패: GitHub 릴리스 정보 요청 오류 — ${errorText(err)}`)
  }

  const assets = Array.isArray(meta.assets) ? meta.assets : []
  const assetMeta = assets.find(a => a.name === target.asset)
  if (!assetMeta) {
    throw new CloudflaredError(
      `cloudflared 자동 설치 실패: 릴리스 ${meta.tag_name ?? '(unknown)'} 에 "${target.asset}" 파일이 없습니다. ` +
        `https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ 에서 직접 설치해 주세요.`,
    )
  }

  // 2. Checksum: prefer the GitHub-computed asset digest, fall back to the release notes block.
  let expectedSha = ''
  if (typeof assetMeta.digest === 'string') {
    const m = assetMeta.digest.match(/^sha256:([0-9a-fA-F]{64})$/)
    if (m) expectedSha = m[1].toLowerCase()
  }
  if (!expectedSha) {
    const fromBody = parseReleaseChecksums(meta.body)[target.asset]
    if (fromBody) expectedSha = fromBody
  }
  if (!expectedSha && !allowUnverified) {
    throw new CloudflaredError(
      `cloudflared 자동 설치 실패: "${target.asset}" 의 SHA256 체크섬을 릴리스 정보에서 찾지 못해 검증할 수 없습니다. ` +
        `검증되지 않은 파일은 설치하지 않습니다. 직접 설치하거나, 신뢰하는 경우 AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED=1 을 설정하세요.`,
    )
  }

  // 3. Download the asset.
  const downloadUrl = assetMeta.browser_download_url || `${CLOUDFLARED_DOWNLOAD_BASE}/${target.asset}`
  let bytes: Buffer
  try {
    const res = await fetcher(downloadUrl, {
      signal: AbortSignal.timeout(downloadTimeoutMs),
      headers: { Accept: 'application/octet-stream' },
    })
    if (!res.ok) {
      throw new CloudflaredError(`cloudflared 자동 설치 실패: 다운로드가 HTTP ${res.status} 로 거부되었습니다 (${downloadUrl}).`)
    }
    bytes = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    if (err instanceof CloudflaredError) throw err
    throw new CloudflaredError(`cloudflared 자동 설치 실패: 다운로드 오류 — ${errorText(err)}`)
  }

  if (bytes.length > MAX_DOWNLOAD_BYTES) {
    throw new CloudflaredError(`cloudflared 자동 설치 실패: 다운로드 크기가 너무 큽니다 (${bytes.length} 바이트).`)
  }
  if (bytes.length < MIN_DOWNLOAD_BYTES) {
    throw new CloudflaredError(`cloudflared 자동 설치 실패: 다운로드된 파일이 너무 작습니다 (${bytes.length} 바이트).`)
  }
  if (typeof assetMeta.size === 'number' && assetMeta.size > 0 && bytes.length !== assetMeta.size) {
    throw new CloudflaredError(
      `cloudflared 자동 설치 실패: 다운로드 크기 불일치 — 받은 ${bytes.length} 바이트, 릴리스 정보 ${assetMeta.size} 바이트.`,
    )
  }
  if (expectedSha) {
    const actualSha = sha256Hex(bytes)
    if (!safeEqualHex(actualSha, expectedSha)) {
      throw new CloudflaredError(
        `cloudflared 자동 설치 실패: SHA256 체크섬이 다릅니다 — 기대 ${expectedSha}, 실제 ${actualSha}. 파일을 설치하지 않았습니다.`,
      )
    }
  }

  // 4. Install atomically (temp file → rename) with 0755 permissions.
  mkdirSync(installDir, { recursive: true })
  const tmpPath = join(installDir, `${target.binaryName}.download-${cryptoRandomBytes(4).toString('hex')}.tmp`)
  try {
    writeFileSync(tmpPath, bytes, { mode: 0o755 })
    if (target.archive === 'tgz') {
      // The darwin tarball contains one file named `cloudflared` at its root.
      const tar = runFn('tar', ['-xzf', tmpPath, '-C', installDir, target.binaryName])
      rmSync(tmpPath, { force: true })
      if (tar.status !== 0) {
        rmSync(finalPath, { force: true })
        throw new CloudflaredError(`cloudflared 자동 설치 실패: 압축 해제(tar) 오류 — ${(tar.stderr || tar.stdout || '').trim()}`)
      }
      if (!existsSync(finalPath)) {
        throw new CloudflaredError(`cloudflared 자동 설치 실패: ${target.asset} 안에서 ${target.binaryName} 을 찾지 못했습니다.`)
      }
      if (platform !== 'win32') chmodSync(finalPath, 0o755)
    } else {
      renameSync(tmpPath, finalPath)
      if (platform !== 'win32') chmodSync(finalPath, 0o755)
    }
  } catch (err) {
    rmSync(tmpPath, { force: true })
    if (err instanceof CloudflaredError) throw err
    throw new CloudflaredError(`cloudflared 자동 설치 실패: 파일 쓰기 오류 — ${errorText(err)}`)
  }

  // 5. Verify the installed binary actually runs.
  let version: string | null = null
  if (options.verifyRun !== false) {
    const check = runFn(finalPath, ['--version'])
    if (check.status !== 0) {
      rmSync(finalPath, { force: true })
      throw new CloudflaredError(
        `cloudflared 자동 설치 실패: 내려받은 파일이 실행되지 않습니다 (exit ${check.status ?? 'null'}) — ${(check.stderr || check.stdout || '').trim().slice(0, 200)}`,
      )
    }
    const m = `${check.stdout}\n${check.stderr}`.match(/cloudflared version\s+(\S+)/i)
    if (m) version = m[1]
  }

  log(`cloudflared ${version ?? ''} 설치 완료: ${finalPath}`.replace('  ', ' '))
  return { path: finalPath, source: 'download', version }
}
