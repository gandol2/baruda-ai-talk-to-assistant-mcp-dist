<#
  ai-talk 설치 도구 (Windows PowerShell, 관리자 권한 필요 없음)

  이 파일 하나로 설치·업데이트·터널 키 변경을 모두 합니다.
  다시 실행하면 지금 설정을 보여 주고, 바꿀지 물어봅니다.

    setup.ps1                                  설정을 보여 주고, 없으면 물어봅니다 (에이전트 auto)
    setup.ps1 -Token "eyJ..." -Url "https://talk-me.example.com"
                                               Named Tunnel 키와 주소를 바로 지정
    setup.ps1 -Quick                           Named Tunnel 설정을 지우고 무료 Quick Tunnel 로 되돌림
    setup.ps1 -Agent codex                     붙일 에이전트 지정: auto(기본) | claude | codex | pi

  실행 방법 (PowerShell 창에서):
    powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
#>
param(
  [string]$Token,
  [string]$Url,
  [string]$Agent = 'auto',
  [switch]$Quick
)

$ErrorActionPreference = 'Stop'

$InstallUrl = 'https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1'
$TokenName = 'AI_TALK_TUNNEL_TOKEN'
$UrlName = 'AI_TALK_PUBLIC_URL'

function Mask-Secret([string]$v) {
  if ([string]::IsNullOrWhiteSpace($v)) { return '(없음)' }
  if ($v.Length -le 8) { return '****(' + $v.Length + '자)' }
  return $v.Substring(0, 4) + '...' + $v.Substring($v.Length - 4) + '(' + $v.Length + '자)'
}

function Get-UserValue([string]$name) {
  return [Environment]::GetEnvironmentVariable($name, 'User')
}

function Set-UserValue([string]$name, [string]$value) {
  [Environment]::SetEnvironmentVariable($name, $value, 'User')
  Set-Item -Path ("Env:" + $name) -Value $value
}

function Clear-UserValue([string]$name) {
  [Environment]::SetEnvironmentVariable($name, $null, 'User')
  Remove-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue
}

function Read-SecretLine([string]$prompt) {
  $secure = Read-Host -AsSecureString $prompt
  return ([System.Net.NetworkCredential]::new('', $secure)).Password
}

function Normalize-TunnelUrl([string]$value) {
  $u = $value.Trim().TrimEnd('/')
  if ($u -notmatch '^https://') { throw 'public address must start with https:// (example: https://talk-me.example.com)' }
  $uri = $null
  if (-not [System.Uri]::TryCreate($u, [System.UriKind]::Absolute, [ref]$uri) -or [string]::IsNullOrWhiteSpace($uri.Host)) {
    throw 'public address is not a valid https address'
  }
  return $u
}

function Test-TunnelToken([string]$value) {
  $t = $value.Trim()
  if ($t.Length -lt 40) { throw 'tunnel token looks too short - copy the whole --token value from Cloudflare' }
  if ($t -notmatch '^[A-Za-z0-9._~+/=-]+$') { throw 'tunnel token contains unexpected characters' }
  return $t
}

Write-Host ''
Write-Host 'ai-talk setup' -ForegroundColor Cyan
Write-Host '-------------'

$currentToken = Get-UserValue $TokenName
$currentUrl = Get-UserValue $UrlName

Write-Host '지금 설정'
Write-Host ('  터널 토큰 : ' + (Mask-Secret $currentToken))
if ([string]::IsNullOrWhiteSpace($currentUrl)) {
  Write-Host '  공개 주소 : (없음 - 무료 Quick Tunnel 사용 중)'
} else {
  Write-Host ('  공개 주소 : ' + $currentUrl)
}
Write-Host ''

$newToken = $Token
$newUrl = $Url
$useTunnel = $true

if ($Quick) {
  $useTunnel = $false
  Write-Host 'Quick Tunnel 로 되돌립니다 (저장된 터널 설정을 지웁니다).' -ForegroundColor Yellow
} elseif ([string]::IsNullOrWhiteSpace($newToken) -and [string]::IsNullOrWhiteSpace($newUrl)) {
  if (-not [string]::IsNullOrWhiteSpace($currentToken) -and -not [string]::IsNullOrWhiteSpace($currentUrl)) {
    $answer = Read-Host '터널 설정을 바꿀까요? 바꾸려면 y, 그대로 두려면 Enter'
    $useTunnel = ($answer -match '^[yY]')
    if (-not $useTunnel) { Write-Host '지금 설정을 그대로 두고 설치를 진행합니다.' }
  } else {
    $answer = Read-Host 'Cloudflare Named Tunnel 을 쓸까요? (내 도메인과 터널 토큰이 있을 때만) 쓰려면 y, 무료 기본 연결이면 Enter'
    $useTunnel = ($answer -match '^[yY]')
    if (-not $useTunnel) { Write-Host '무료 Quick Tunnel 로 설치합니다. 주소가 열 때마다 바뀝니다.' }
  }
}

if ($useTunnel -and ([string]::IsNullOrWhiteSpace($newToken) -or [string]::IsNullOrWhiteSpace($newUrl))) {
  Write-Host ''
  Write-Host 'Cloudflare 대시보드의 터널 토큰과 공개 주소가 필요합니다.'
  Write-Host '  토큰: Zero Trust > Networks > Tunnels > 내 터널 > 화면의 --token 값'
  Write-Host '  주소: 같은 터널의 Public Hostname (예: https://talk-me.example.com, 서비스는 http://127.0.0.1:43100)'
  Write-Host ''

  if ([string]::IsNullOrWhiteSpace($newToken)) {
    if ([string]::IsNullOrWhiteSpace($currentToken)) {
      Write-Host '토큰을 붙여 넣고 Enter 를 누르세요. 화면에는 보이지 않습니다.'
      $newToken = Read-SecretLine '터널 토큰'
      if ([string]::IsNullOrWhiteSpace($newToken)) { throw 'tunnel token is empty' }
    } else {
      Write-Host ('저장된 토큰을 그대로 쓰려면 Enter, 바꾸려면 새 토큰을 붙여 넣고 Enter. 현재: ' + (Mask-Secret $currentToken))
      $typed = Read-SecretLine '터널 토큰'
      if ([string]::IsNullOrWhiteSpace($typed)) { $newToken = $currentToken } else { $newToken = $typed }
    }
  }

  if ([string]::IsNullOrWhiteSpace($newUrl)) {
    $hint = if ([string]::IsNullOrWhiteSpace($currentUrl)) { 'https://talk-me.example.com' } else { $currentUrl }
    $typedUrl = Read-Host ('공개 주소를 입력하세요 (예: ' + $hint + ')')
    if ([string]::IsNullOrWhiteSpace($typedUrl)) { $typedUrl = $currentUrl }
    if ([string]::IsNullOrWhiteSpace($typedUrl)) { throw 'public address is empty' }
    $newUrl = $typedUrl
  }
}

if ($useTunnel) {
  $newToken = Test-TunnelToken $newToken
  $newUrl = Normalize-TunnelUrl $newUrl
  Set-UserValue $TokenName $newToken
  Set-UserValue $UrlName $newUrl
  Write-Host ''
  Write-Host ('저장했습니다.  토큰 ' + (Mask-Secret $newToken) + '  주소 ' + $newUrl) -ForegroundColor Green
} else {
  Clear-UserValue $TokenName
  Clear-UserValue $UrlName
  Write-Host '저장된 터널 설정을 지웠습니다.' -ForegroundColor Green
}

$env:AI_TALK_AGENT = $Agent
Write-Host ''
Write-Host ('설치를 시작합니다 (에이전트: ' + $Agent + '). 몇 분 걸릴 수 있습니다.')

$tempScript = Join-Path ([IO.Path]::GetTempPath()) ('ai-talk-setup-' + [Guid]::NewGuid().ToString('N') + '.ps1')
try {
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -fsSL -o $tempScript $InstallUrl
    if ($LASTEXITCODE -ne 0) { throw 'could not download the installer' }
  } else {
    Invoke-WebRequest -UseBasicParsing -Uri $InstallUrl -OutFile $tempScript
  }
  $shell = (Get-Process -Id $PID).Path
  & $shell -NoProfile -ExecutionPolicy Bypass -File $tempScript
  if ($LASTEXITCODE -ne 0) { throw ('installer failed (exit ' + $LASTEXITCODE + ')') }
} finally {
  Remove-Item -Force $tempScript -ErrorAction SilentlyContinue
}

Write-Host ''
Write-Host '끝났습니다.' -ForegroundColor Green
Write-Host '채팅방(Claude Code / Codex / Pi)을 새로 열고 "비서 연결해 줘"라고 말하세요.'
Write-Host '터널 키나 주소를 바꾸려면 이 파일을 다시 실행하면 됩니다.'
