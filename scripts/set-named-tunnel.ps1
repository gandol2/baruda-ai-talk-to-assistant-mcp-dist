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
#   3) Close and reopen Codex / Claude Code / Pi (and the terminal) so the new variables apply.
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
  Write-Host "Next: close and reopen the terminal, then restart Codex / Claude Code / Pi."
  Write-Host "Cloudflare Public Hostname must point at http://127.0.0.1:43100 (or your AI_TALK_PORT)."
}
catch {
  Fail $_.Exception.Message
}
