# ai-talk-to-assistant-mcp uninstaller (Windows PowerShell 5.1 / PowerShell 7)
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-DryRun] [-Yes]
# Stops the ai-talk background program first.
# Removes: the Claude Code plugin + marketplace, the Pi extension, the Codex / Pi "ai-talk" MCP registrations (through each
# CLI's own remove command; config files are never edited here), the install folder and the session hint files.
# Exit codes: 0 done, 1 refused or something could not be removed, 2 not confirmed, 3 files are in use.
param([switch]$DryRun, [switch]$Yes)
$ErrorActionPreference = 'Stop'

function Say($text) { Write-Host "ai-talk: $text" }
function Stop-Refused($why) { Say "refusing to uninstall: $why"; Say 'nothing was removed.'; exit 1 }

function Get-LongPath($path) {
  # Windows PowerShell 5.1 (.NET Framework) needs the \\?\ prefix for paths over 260 characters.
  if ($PSVersionTable.PSVersion.Major -lt 6 -and $path -match '^[A-Za-z]:\\') { return "\\?\$path" }
  return $path
}
function Test-Link($path) {
  $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  return [bool]($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))
}

# ---- install folder -------------------------------------------------------
$userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }
if ($null -ne $env:AI_TALK_HOME -and $env:AI_TALK_HOME -ne '') { $rawHome = $env:AI_TALK_HOME }
elseif ($env:LOCALAPPDATA) { $rawHome = Join-Path $env:LOCALAPPDATA 'ai-talk-to-assistant-mcp' }
elseif ($userHome) { $rawHome = Join-Path $userHome 'ai-talk-to-assistant-mcp' }
else { $rawHome = '' }

if (-not $rawHome.Trim()) { Stop-Refused 'the install folder path is empty' }
if ($rawHome -notmatch '^([A-Za-z]:[\\/]|\\\\|/)') { Stop-Refused "the install folder is not an absolute path: $rawHome" }
$HomeDir = [IO.Path]::GetFullPath($rawHome).TrimEnd('\', '/')
$root = [string][IO.Path]::GetPathRoot([IO.Path]::GetFullPath($rawHome))
if (-not $HomeDir -or $HomeDir -eq $root.TrimEnd('\', '/')) { Stop-Refused "the install folder is a drive or share root: $rawHome" }
if ($userHome) {
  $userFull = [IO.Path]::GetFullPath($userHome).TrimEnd('\', '/')
  $sep = [IO.Path]::DirectorySeparatorChar
  if (("$userFull$sep").StartsWith("$HomeDir$sep", [StringComparison]::OrdinalIgnoreCase)) {
    Stop-Refused "the install folder is your home folder or contains it: $HomeDir"
  }
}
$AppDir = Join-Path $HomeDir 'app'
$BinDir = Join-Path $HomeDir 'bin'
$RuntimeDir = Join-Path $HomeDir 'runtime'
foreach ($dir in $HomeDir, $AppDir, $BinDir, $RuntimeDir) {
  if (Test-Link $dir) { Stop-Refused "$dir is a symbolic link or junction" }
}

$channelMarker = Join-Path (Join-Path (Join-Path (Join-Path $AppDir 'packages') 'core') 'src') 'channel.ts'
$manifestMarker = Join-Path $AppDir 'MANIFEST.txt'
$isOurs = (Test-Path -LiteralPath $channelMarker -PathType Leaf) -and (Test-Path -LiteralPath $manifestMarker -PathType Leaf)
# an empty app\ folder left over from an earlier run is safe to remove
$emptyApp = (Test-Path -LiteralPath $AppDir -PathType Container) -and -not (Get-ChildItem -LiteralPath $AppDir -Force | Select-Object -First 1)

$cloudflared = @()
if ($isOurs -and (Test-Path -LiteralPath $BinDir)) {
  $cloudflared = @(Get-ChildItem -LiteralPath $BinDir -Force -Filter 'cloudflared*' | Where-Object { -not $_.PSIsContainer } | ForEach-Object { $_.FullName })
}

# ---- session hint files (same path rules as session-hint.ts) --------------
$configDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } elseif ($userHome) { Join-Path $userHome '.claude' } else { '' }
$hintBases = @()
if ($env:CLAUDE_PLUGIN_DATA) { $hintBases += @{ Path = $env:CLAUDE_PLUGIN_DATA; RemoveBase = $false } }
if ($configDir) {
  $hintBases += @{ Path = (Join-Path (Join-Path $configDir 'channels') 'ai-talk'); RemoveBase = $true }
  $hintBases += @{ Path = (Join-Path (Join-Path (Join-Path $configDir 'plugins') 'data') 'ai-talk-ai-talk-local'); RemoveBase = $true }
}
$hints = @()
foreach ($base in $hintBases) {
  foreach ($kind in @{ Name = 'mailbox'; Pattern = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json(\.\w+)*$' }, @{ Name = 'current-session'; Pattern = '^[0-9a-f]{16}\.json$' }) {
  $dir = Join-Path $base.Path $kind.Name
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { continue }
  if ((Test-Link $base.Path) -or (Test-Link $dir)) { Say "skipping $dir (symbolic link or junction)"; continue }
  $files = @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { -not $_.PSIsContainer -and $_.Name -match $kind.Pattern } | ForEach-Object { $_.FullName })
  $hints += @{ Dir = $dir; Base = $base.Path; RemoveBase = $base.RemoveBase; Files = $files }
  }
}

# ---- CLI registrations ----------------------------------------------------
$registrations = @(
  @{ Cli = 'claude'; Args = @('plugin', 'uninstall', 'ai-talk@ai-talk-local') },
  @{ Cli = 'claude'; Args = @('plugin', 'marketplace', 'remove', 'ai-talk-local') },
  @{ Cli = 'codex'; Args = @('mcp', 'remove', 'ai-talk') },
  @{ Cli = 'pi'; Args = @('mcp', 'remove', 'ai-talk') },
  @{ Cli = 'pi'; Args = @('remove', (Join-Path (Join-Path (Join-Path $AppDir 'packages') 'adapters') 'pi-agent')) }
)
foreach ($r in $registrations) {
  $r.Found = [bool](Get-Command $r.Cli -CommandType Application, ExternalScript -ErrorAction SilentlyContinue)
}

# ---- background program ---------------------------------------------------
$startScript = Join-Path $AppDir 'packages\daemon\src\start.ts'
$bun = $null
if ($isOurs) {
  $bunDirs = @(if ($env:BUN_INSTALL) { $env:BUN_INSTALL }) + @(if ($userHome) { Join-Path $userHome '.bun' })
  $found = Get-Command bun -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $bun = $found.Source }
  else { $bun = $bunDirs | ForEach-Object { Join-Path $_ 'bin\bun.exe' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1 }
}
# Runs one of our scripts with Bun. $false when it failed or cannot run.
function Invoke-Ours($script, $flag) {
  $previous = $ErrorActionPreference
  $previousHome = $env:AI_TALK_HOME
  $ErrorActionPreference = 'Continue'
  $global:LASTEXITCODE = $null
  try {
    $env:AI_TALK_HOME = $HomeDir
    $null | & $bun $script $flag 2>&1 | ForEach-Object { Write-Host "  $_" }
    return $LASTEXITCODE -eq 0
  } catch { Write-Host "  $($_.Exception.Message)"; return $false }
  finally { $ErrorActionPreference = $previous; $env:AI_TALK_HOME = $previousHome }
}

# ---- processes that run from the install folder ---------------------------
function Get-Blockers {
  if ($env:OS -ne 'Windows_NT') { return @() }
  try { $all = @(Get-CimInstance Win32_Process) } catch { return @() }
  $mine = @{}
  $id = $PID
  while ($id -and -not $mine.ContainsKey([int]$id)) {
    $mine[[int]$id] = $true
    $id = ($all | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1).ParentProcessId
  }
  $prefix = ($HomeDir + '\').ToLowerInvariant()
  @($all | Where-Object {
      -not $mine.ContainsKey([int]$_.ProcessId) -and (
        ($_.ExecutablePath -and $_.ExecutablePath.ToLowerInvariant().StartsWith($prefix)) -or
        ($_.Name -match '^(bun|node|cloudflared)' -and $_.CommandLine -and $_.CommandLine.Replace('/', '\').ToLowerInvariant().Contains($prefix))
      )
    } | ForEach-Object { "PID $($_.ProcessId)  $($_.Name)" })
}

# ---- plan -----------------------------------------------------------------
if ($isOurs -and (Test-Path -LiteralPath $startScript)) { Say 'this will stop the ai-talk background program; open connections end.' }
Say 'this will remove:'
foreach ($r in $registrations) {
  $line = "$($r.Cli) $($r.Args -join ' ')"
  if ($r.Found) { Write-Host "  run    $line" } else { Write-Host "  skip   $line  ($($r.Cli) CLI not found; remove it yourself if you registered it)" }
}
if ($isOurs) {
  Write-Host "  delete $AppDir"
  foreach ($f in $cloudflared) { Write-Host "  delete $f" }
  if (Test-Path -LiteralPath $RuntimeDir) { Write-Host "  delete $RuntimeDir" }
  Write-Host "  delete $HomeDir  (only if nothing else is left in it)"
} elseif ($emptyApp) {
  Write-Host "  delete $AppDir  (empty)"
} elseif (Test-Path -LiteralPath $HomeDir) {
  Write-Host "  keep   $HomeDir  (no ai-talk install marker: app\packages\core\src\channel.ts and app\MANIFEST.txt)"
} else {
  Write-Host "  none   $HomeDir does not exist"
}
foreach ($h in $hints) { Write-Host "  delete $($h.Dir)  ($($h.Files.Count) session hint files)" }

if ($DryRun) { Say 'dry run: nothing was removed.'; exit 0 }

if (-not $Yes) {
  $answer = $null
  if (-not [Console]::IsInputRedirected) {
    try { $answer = Read-Host 'Close ai-talk channels and agent sessions first. Remove the items above? [y/N]' } catch { $answer = $null }
  }
  if ($null -eq $answer) { Say 'cannot ask for confirmation here; nothing was removed. Run again with -Yes.'; exit 2 }
  if ($answer -notmatch '^\s*(y|yes)\s*$') { Say 'cancelled; nothing was removed.'; exit 2 }
}

# ---- stop the background program, then see what else is running ------------
if ($bun -and (Test-Path -LiteralPath $startScript)) {
  if (Invoke-Ours $startScript '--stop') { Say 'stopped the background program' } else { Say 'the background program could not be stopped' }
}
$blockers = @(if ($isOurs) { Get-Blockers })
# Helpers waiting for a message end by themselves once the program is gone.
for ($i = 0; $i -lt 3 -and $blockers.Count; $i++) { Start-Sleep -Seconds 1; $blockers = @(Get-Blockers) }
if ($blockers.Count) {
  Say 'these processes are running from the install folder:'
  $blockers | ForEach-Object { Write-Host "  $_" }
  Say 'close the agent sessions that use ai-talk, then run this again. Nothing was removed.'
  exit 3
}

# ---- lock check: find out before deleting anything ------------------------
# leave the folder we are about to delete
$temp = [IO.Path]::GetTempPath()
Set-Location -LiteralPath $temp
[Environment]::CurrentDirectory = $temp

function Get-Locked {
  $locked = @()
  foreach ($f in $cloudflared) {
    if (-not (Test-Path -LiteralPath $f)) { continue }
    try { [IO.File]::Open((Get-LongPath $f), 'Open', 'ReadWrite', 'None').Dispose() }
    catch [UnauthorizedAccessException] { if (-not (Get-Item -LiteralPath $f -Force).IsReadOnly) { $locked += $f } }
    catch { $locked += $f }
  }
  if (($isOurs -or $emptyApp) -and $env:OS -eq 'Windows_NT') {
    # Windows refuses to rename a folder that a process has open or uses as its current folder.
    $probe = "$AppDir.uninstall-check"
    try {
      [IO.Directory]::Move((Get-LongPath $AppDir), (Get-LongPath $probe))
      [IO.Directory]::Move((Get-LongPath $probe), (Get-LongPath $AppDir))
    } catch { $locked += $AppDir }
  }
  return $locked
}
$locked = @(Get-Locked)
if ($locked.Count) {
  Say 'in use, so nothing was removed:'
  $locked | ForEach-Object { Write-Host "  $_" }
  Say 'close agent sessions that use ai-talk, cloudflared, and terminals or editors opened inside the folder, then run this again.'
  exit 3
}

# ---- registrations --------------------------------------------------------
$failures = @()
foreach ($r in $registrations) {
  if (-not $r.Found) { continue }
  $cli = $r.Cli
  $cliArgs = $r.Args
  $line = "$cli $($cliArgs -join ' ')"
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $global:LASTEXITCODE = $null
  try { $output = @($null | & $cli @cliArgs 2>&1 | ForEach-Object { "$_" }); $code = $LASTEXITCODE }
  catch { $output = @($_.Exception.Message); $code = 1 }
  finally { $ErrorActionPreference = $previous }
  if ($code -eq 0) { Say "done: $line" }
  elseif (($output -join ' ') -match 'not found|not installed|not configured|does not exist|no matching package|no (global |project )?mcp server') { Say "was not registered: $line" }
  else {
    Say "failed (exit $code): $line"
    $output | ForEach-Object { Write-Host "  $_" }
    $failures += $line
  }
}

# ---- files ----------------------------------------------------------------
$script:stuck = @()
# Deletes a tree without following links or junctions. Files listed in $keep (and their folders) stay.
function Remove-Tree($path, $keep) {
  if ($keep -contains ($path -replace '^\\\\\?\\', '')) { return }
  try {
    $long = Get-LongPath $path
    $attributes = [IO.File]::GetAttributes($long)
    $isDir = [bool]($attributes -band [IO.FileAttributes]::Directory)
    if ($isDir -and -not ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
      foreach ($child in [IO.Directory]::GetFileSystemEntries($long)) { Remove-Tree $child $keep }
      if ([IO.Directory]::GetFileSystemEntries($long).Length -eq 0) { [IO.Directory]::Delete($long, $false) }
    } else {
      [IO.File]::SetAttributes($long, [IO.FileAttributes]::Normal)
      if ($isDir) { [IO.Directory]::Delete($long, $false) } else { [IO.File]::Delete($long) }
    }
  } catch {
    # Already gone: the agents' own commands above delete some of these files.
    $cause = $_.Exception.GetBaseException()
    if ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException]) { return }
    $script:stuck += "$($path -replace '^\\\\\?\\', '')  ($($_.Exception.Message))"
  }
}

if ($isOurs) {
  foreach ($f in $cloudflared) { Remove-Tree $f @() }
  if (Test-Path -LiteralPath $RuntimeDir) { Remove-Tree $RuntimeDir @() }
  # The markers (and this script) go last, so that a run that stops half way can simply be repeated.
  $keep = @($channelMarker, $manifestMarker, (Join-Path $AppDir 'uninstall.ps1'), (Join-Path $AppDir 'uninstall.sh'))
  Remove-Tree $AppDir $keep
  if (-not $script:stuck.Count) { Remove-Tree $AppDir @() }
} elseif ($emptyApp) {
  Remove-Tree $AppDir @()
}
if ($isOurs -or $emptyApp) {
  foreach ($dir in $BinDir, $HomeDir) {
    if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
      try { [IO.Directory]::Delete($dir, $false) } catch { $script:stuck += "$dir  ($($_.Exception.Message))" }
    }
  }
}
foreach ($h in $hints) {
  foreach ($f in $h.Files) { Remove-Tree $f @() }
  $dirs = @($h.Dir)
  if ($h.RemoveBase) { $dirs += $h.Base }
  foreach ($dir in $dirs) {
    if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
      try { [IO.Directory]::Delete($dir, $false) } catch { $script:stuck += "$dir  ($($_.Exception.Message))" }
    }
  }
}

if ($script:stuck.Count) {
  Say 'could not delete (in use or no permission):'
  $script:stuck | Select-Object -First 10 | ForEach-Object { Write-Host "  $_" }
  Say 'close whatever uses these files (agent sessions, cloudflared, terminals, editors), then run this again.'
  exit 3
}
if ($failures.Count) { Say 'finished, but the registrations above could not be removed; run those commands yourself.'; exit 1 }
if (Test-Path -LiteralPath $HomeDir) { Say "uninstalled. Left in place: $HomeDir" } else { Say 'uninstalled.' }
exit 0
