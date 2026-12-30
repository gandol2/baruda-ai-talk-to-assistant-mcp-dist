# ai-talk - Cloudflare Named Tunnel environment setup (Windows PowerShell)
# [REQUIRED] Fill in these two values with your real Named Tunnel token and public URL.
# (They are EMPTY in the repository on purpose. Never commit a filled-in copy.)
$AI_TALK_TUNNEL_TOKEN = ""
$AI_TALK_PUBLIC_URL = ""
# (Default port: 43100 - Cloudflare Public Hostname must point at http://127.0.0.1:43100.)
#
# How to use:
#   1) Fill in the two values right above.
#   2) Run this script:  powershell -ExecutionPolicy Bypass -File .\scripts\set-named-tunnel.ps1
#   ai-talk is restarted with the new values at once; open connections end.
#   Several PCs: one tunnel (token) and one hostname PER PC. The same token on two PCs breaks connections.
#
# Cloudflare dashboard:
#   Zero Trust -> Networks -> Tunnels -> (your tunnel) -> Public Hostname
#     Service: http://127.0.0.1:43100
#   When AI_TALK_PORT is not set, ai-talk listens on 127.0.0.1:43100 with a Named Tunnel.
#   If you change AI_TALK_PORT yourself, change the Public Hostname service port to match.
#   Named Tunnel is selected only when BOTH AI_TALK_TUNNEL_TOKEN and AI_TALK_PUBLIC_URL are set;
#   otherwise ai-talk keeps using the Cloudflare Quick Tunnel.

$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Host "ai-talk set-named-tunnel: $Message" -ForegroundColor Red
  exit 1
}

function Mask-Secret([string]$Value) {
  $len = $Value.Length
  if ($len -le 8) { return "****($len chars)" }
  return ($Value.Substring(0, 4) + [char]0x2026 + $Value.Substring($len - 4) + "($len chars)")
}

$token = ([string]$AI_TALK_TUNNEL_TOKEN).Trim()
$publicUrl = ([string]$AI_TALK_PUBLIC_URL).Trim()

if ([string]::IsNullOrWhiteSpace($token)) { Fail "AI_TALK_TUNNEL_TOKEN is empty. Fill it in at the top of this script first." }
if ([string]::IsNullOrWhiteSpace($publicUrl)) { Fail "AI_TALK_PUBLIC_URL is empty. Fill it in at the top of this script first." }

try {
  if ($token -notmatch '^[A-Za-z0-9._~+/=-]+$') { Fail "AI_TALK_TUNNEL_TOKEN contains unexpected characters." }

  # Normalize: drop trailing slashes, require https://
  $publicUrl = $publicUrl.TrimEnd('/')
  if ($publicUrl -notmatch '^https://') { Fail "AI_TALK_PUBLIC_URL must start with https:// (got: $publicUrl)." }
  $uri = $null
  if (-not [System.Uri]::TryCreate($publicUrl, [System.UriKind]::Absolute, [ref]$uri) -or [string]::IsNullOrWhiteSpace($uri.Host)) {
    Fail "AI_TALK_PUBLIC_URL is not a valid https URL."
  }
  if ($uri.Scheme -ne 'https') { Fail "AI_TALK_PUBLIC_URL must start with https://." }

  # User-level variables (persist for new processes) + current process.
  [Environment]::SetEnvironmentVariable('AI_TALK_TUNNEL_TOKEN', $token, 'User')
  [Environment]::SetEnvironmentVariable('AI_TALK_PUBLIC_URL', $publicUrl, 'User')
  $env:AI_TALK_TUNNEL_TOKEN = $token
  $env:AI_TALK_PUBLIC_URL = $publicUrl

  # Read back from the User scope to confirm it was saved (never print the token).
  $savedUrl = [Environment]::GetEnvironmentVariable('AI_TALK_PUBLIC_URL', 'User')
  $savedToken = [Environment]::GetEnvironmentVariable('AI_TALK_TUNNEL_TOKEN', 'User')
  if ($savedUrl -ne $publicUrl -or $savedToken -ne $token) {
    Fail "Could not verify the User environment variables after saving. Run PowerShell as your own user (not as another account) and try again."
  }

  $portShown = if ([string]::IsNullOrWhiteSpace([string]$env:AI_TALK_PORT)) { '43100 (AI_TALK_PORT not set; Named Tunnel default)' } else { "$($env:AI_TALK_PORT) (AI_TALK_PORT set)" }

  Write-Host "ai-talk Named Tunnel saved (User environment variables)."
  Write-Host "  public : $publicUrl"
  Write-Host "  token  : $(Mask-Secret $token)"
  Write-Host "  port   : $portShown"
  Write-Host ""

  # The installed app, not this copy of the repository.
  if ($env:AI_TALK_HOME) { $homeDir = $env:AI_TALK_HOME }
  elseif ($env:LOCALAPPDATA) { $homeDir = Join-Path $env:LOCALAPPDATA 'ai-talk-to-assistant-mcp' }
  else { $homeDir = Join-Path $env:USERPROFILE 'ai-talk-to-assistant-mcp' }
  $startScript = Join-Path $homeDir 'app\packages\daemon\src\start.ts'
  $bunRoot = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }
  $bunCommand = Get-Command bun -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $bun = if ($bunCommand) { $bunCommand.Source } else { Join-Path $bunRoot 'bin\bun.exe' }
  if (-not (Test-Path -LiteralPath $startScript)) {
    Write-Host "ai-talk is not installed yet. Install it from a new terminal; it will use these values."
  } else {
    Write-Host "Restarting ai-talk with the new values. Open connections end."
    $restarted = $false
    try {
      # Windows PowerShell 5.1 treats stderr text as an error with 'Stop'.
      $ErrorActionPreference = 'Continue'
      & $bun $startScript --restart
      $restarted = $LASTEXITCODE -eq 0
    } catch { Write-Host "  $($_.Exception.Message)" }
    finally { $ErrorActionPreference = 'Stop' }
    if ($restarted) { Write-Host "Next: ask for a new connection in your chat (say: connect my assistant)." }
    else { Write-Host "ai-talk could not be restarted. Restart this PC to apply the new values." -ForegroundColor Yellow }
  }
  Write-Host "Cloudflare Public Hostname must point at http://127.0.0.1:43100 (or your AI_TALK_PORT)."
}
catch {
  Fail $_.Exception.Message
}
