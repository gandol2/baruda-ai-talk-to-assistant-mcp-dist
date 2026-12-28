# ai-talk-to-assistant-mcp installer (Windows PowerShell, no admin rights)
#   - bundle      -> %AI_TALK_HOME% or %LOCALAPPDATA%\ai-talk-to-assistant-mcp\app   (public dist repo)
#   - cloudflared -> <home>\bin\cloudflared.exe  (official GitHub Releases asset, SHA-256 verified)
# Dev options: $env:AI_TALK_BUNDLE_FILE (local .tar.gz), $env:AI_TALK_HOME, $env:CLOUDFLARED_PATH,
#              $env:AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED = '1'
$ErrorActionPreference = 'Stop'

$DistTarballUrl = 'https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/archive/refs/heads/main.tar.gz'
$ReleasesApi = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest'

if ($env:AI_TALK_HOME) { $HomeDir = $env:AI_TALK_HOME }
elseif ($env:LOCALAPPDATA) { $HomeDir = Join-Path $env:LOCALAPPDATA 'ai-talk-to-assistant-mcp' }
else { $HomeDir = Join-Path $env:USERPROFILE 'ai-talk-to-assistant-mcp' }

$AppDir = Join-Path $HomeDir 'app'
$BinDir = Join-Path $HomeDir 'bin'
New-Item -ItemType Directory -Force -Path $HomeDir, $BinDir | Out-Null

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('ai-talk-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null

try {
  # 1) bundle -> app\
  Write-Host "ai-talk: installing bundle into $AppDir"
  $bundle = Join-Path $Tmp 'bundle.tar.gz'
  if ($env:AI_TALK_BUNDLE_FILE) {
    if (-not (Test-Path $env:AI_TALK_BUNDLE_FILE)) { throw "AI_TALK_BUNDLE_FILE not found: $($env:AI_TALK_BUNDLE_FILE)" }
    Copy-Item -Force $env:AI_TALK_BUNDLE_FILE $bundle
  } else {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $DistTarballUrl -OutFile $bundle
    } catch {
      throw "could not download bundle: $DistTarballUrl ($($_.Exception.Message))"
    }
  }
  $extract = Join-Path $Tmp 'extract'
  New-Item -ItemType Directory -Force -Path $extract | Out-Null
  # Windows' own tar: a GNU tar found first on PATH (Git Bash) reads C: as a remote host.
  $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
  if (-not (Test-Path $tar)) { $tar = 'tar.exe' }
  & $tar -xzf $bundle -C $extract
  if ($LASTEXITCODE -ne 0) { throw 'could not extract bundle (tar.exe failed)' }
  $src = Get-ChildItem -Path $extract -Directory | Select-Object -First 1
  if (-not $src -or -not (Test-Path (Join-Path $src.FullName 'packages\core\src\channel.ts'))) {
    throw 'unexpected bundle layout (missing packages\core\src\channel.ts)'
  }
  # Never delete the old app folder first: an open agent session keeps its adapter folder in use, and the
  # delete would stop half way. Move it aside as a whole; when that is refused, write over it instead.
  $old = "$AppDir.old-" + [Guid]::NewGuid().ToString('N').Substring(0, 8)
  $moved = $false
  if (Test-Path $AppDir) {
    try { [IO.Directory]::Move($AppDir, $old); $moved = $true } catch { }
  }
  if ((Test-Path $AppDir) -and -not $moved) {
    Copy-Item -Recurse -Force -Path (Join-Path $src.FullName '*') -Destination $AppDir
    Write-Host 'ai-talk: the installed files are in use by an open agent session, so they were updated in place.'
    Write-Host 'ai-talk: restart your agent sessions to use the new version.'
  } else {
    try {
      Copy-Item -Recurse -Force $src.FullName $AppDir
    } catch {
      if ($moved) {
        if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
        [IO.Directory]::Move($old, $AppDir)
      }
      throw
    }
    if ($moved) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }
  }

  # 2) cloudflared -> bin\cloudflared.exe
  $cfBin = Join-Path $BinDir 'cloudflared.exe'
  $cfAsset = 'cloudflared-windows-amd64.exe'
  if ($env:CLOUDFLARED_PATH) {
    Write-Host "ai-talk: using CLOUDFLARED_PATH=$($env:CLOUDFLARED_PATH)"
  } elseif (Test-Path $cfBin) {
    Write-Host "ai-talk: cloudflared already present at $cfBin"
  } elseif (Get-Command cloudflared -ErrorAction SilentlyContinue) {
    Write-Host 'ai-talk: using cloudflared from PATH'
  } else {
    if (-not [Environment]::Is64BitOperatingSystem) { throw '32-bit Windows is not supported; install cloudflared manually and set CLOUDFLARED_PATH' }
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { throw 'Windows ARM64 has no official cloudflared build; install it manually and set CLOUDFLARED_PATH' }
    Write-Host "ai-talk: downloading cloudflared ($cfAsset) from GitHub Releases"
    $meta = Invoke-RestMethod -Headers @{ 'User-Agent' = 'ai-talk-installer'; 'Accept' = 'application/vnd.github+json' } -Uri $ReleasesApi
    $asset = $meta.assets | Where-Object { $_.name -eq $cfAsset } | Select-Object -First 1
    if (-not $asset) { throw "release has no asset named $cfAsset" }
    $expected = $null
    if ($asset.digest -and ($asset.digest -match '^sha256:([0-9a-fA-F]{64})$')) { $expected = $Matches[1].ToLower() }
    if (-not $expected -and $env:AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED -ne '1') {
      throw "no SHA256 digest for $cfAsset in release metadata; refusing unverified install (set AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED=1 to override)"
    }
    $dl = Join-Path $Tmp $cfAsset
    Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $dl
    if ($expected) {
      $actual = (Get-FileHash -Algorithm SHA256 -Path $dl).Hash.ToLower()
      if ($actual -ne $expected) { throw "SHA256 mismatch for $cfAsset (expected $expected, got $actual)" }
    }
    Move-Item -Force $dl $cfBin
    & $cfBin --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Remove-Item -Force $cfBin; throw 'downloaded cloudflared did not run' }
    Write-Host "ai-talk: cloudflared installed at $cfBin"
  }

  # 3) dependencies (best effort when bun exists)
  # With AI_TALK_AGENT the caller wants a finished setup, so a missing Bun is installed too (official installer, no admin rights).
  if ($env:AI_TALK_AGENT -and -not (Get-Command bun -ErrorAction SilentlyContinue)) {
    $bunBin = Join-Path $(if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }) 'bin'
    if (-not (Test-Path (Join-Path $bunBin 'bun.exe'))) {
      Write-Host 'ai-talk: installing Bun (https://bun.sh)'
      $shell = (Get-Process -Id $PID).Path
      & $shell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://bun.sh/install.ps1 | iex'
    }
    $env:PATH = "$bunBin;$env:PATH"
    $env:AI_TALK_NEW_WINDOW = '1'
    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { throw 'Bun could not be installed. Install it from https://bun.sh and run this again.' }
  }

  if (Get-Command bun -ErrorAction SilentlyContinue) {
    Push-Location $AppDir
    $previousPreference = $ErrorActionPreference
    try {
      # bun writes progress to stderr; with 'Stop', Windows PowerShell 5.1 would treat that as an error.
      $ErrorActionPreference = 'Continue'
      $global:LASTEXITCODE = $null
      $depsOutput = @(& bun install --no-summary 2>&1 | ForEach-Object { "$_" })
      if ($LASTEXITCODE -eq 0) {
        Write-Host 'ai-talk: dependencies installed'
      } else {
        Write-Host "ai-talk: bun install failed (exit $LASTEXITCODE); it will retry on first channel open. Output:"
        $depsOutput | ForEach-Object { Write-Host "  $_" }
      }
    } catch {
      Write-Host "ai-talk: bun install failed; it will retry on first channel open. $($_.Exception.Message)"
    } finally {
      $ErrorActionPreference = $previousPreference
      Pop-Location
    }
  } else {
    Write-Host 'ai-talk: bun not found - install Bun from https://bun.sh (needed to run the adapters)'
  }

  Write-Host ''
  Write-Host 'ai-talk is installed.'
  Write-Host "  home : $HomeDir"
  Write-Host "  app  : $AppDir"
  Write-Host "  bin  : $cfBin"
  if ($env:AI_TALK_AGENT) {
    & bun (Join-Path $AppDir 'packages\adapters\register.ts') $env:AI_TALK_AGENT
    if ($LASTEXITCODE -ne 0) { throw "ai-talk is installed, but could not be added to $($env:AI_TALK_AGENT)" }
  } else {
    Write-Host "Next: read $AppDir\INSTALL.md and $AppDir\docs\setup\<agent>.md (claude-code | codex-cli | pi-agent)."
  }
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
