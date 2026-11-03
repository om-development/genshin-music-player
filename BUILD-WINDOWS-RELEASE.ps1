$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$Version = '27.3.1'
$Log = Join-Path $Root 'build-release.log'
$Stage = Join-Path $Root '_release_staging'
$Release = Join-Path $Root 'release'

function Require-Command([string]$Name, [string]$Help) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name was not found. $Help"
  }
}

function Run-Step([string]$Title, [scriptblock]$Action) {
  Write-Host ""
  Write-Host "=== $Title ===" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "$Title failed with exit code $LASTEXITCODE"
  }
}

try {
  if (Test-Path $Log) { Remove-Item $Log -Force }
  Start-Transcript -Path $Log -Force | Out-Null

  Write-Host "Genshin Music Player v$Version - Windows Release Builder" -ForegroundColor Green
  Write-Host "Builder revision: MIDI-HANDOFF-FIX-v5"
  Write-Host "Project: $Root"
  Write-Host "Log: $Log"

  Require-Command node 'Install Node.js 24.18.0 or newer.'
  Require-Command pnpm 'Install pnpm 11.x.'
  Require-Command cargo 'Install the Rust toolchain (rustup + stable MSVC toolchain).'
  Require-Command rustc 'Install the Rust toolchain (rustup + stable MSVC toolchain).'

  $nodeVersion = (& node --version).Trim()
  $pnpmVersion = (& pnpm --version).Trim()
  $rustVersion = (& rustc --version).Trim()
  Write-Host "Node:  $nodeVersion"
  Write-Host "pnpm:  $pnpmVersion"
  Write-Host "Rust:  $rustVersion"

  $parsedNodeVersion = [version]($nodeVersion -replace '^v','')
  if ($parsedNodeVersion -lt [version]'24.18.0') {
    throw "Node.js 24.18.0+ is required by the pinned Composer build. Current: $nodeVersion"
  }

  # Do not wipe a previous successful release before a new build succeeds.
  if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
  New-Item -ItemType Directory -Path $Stage | Out-Null

  Run-Step '[1/4] Installing project dependencies' {
    & pnpm install --no-frozen-lockfile
  }

  # Rebuild the pinned local Composer bridge before packaging. The release must not
  # silently ship stale bundled/composer assets because that can break MIDI handoff.
  Run-Step '[2/4] Building Tauri application + NSIS installer' {
    & pnpm tauri build --config src-tauri/tauri.release.conf.json --bundles nsis
  }

  Write-Host ""
  Write-Host '=== [3/4] Locating Windows build outputs ===' -ForegroundColor Cyan
  $releaseRoots = @(
    (Join-Path $Root 'target\release'),
    (Join-Path $Root 'src-tauri\target\release')
  ) | Where-Object { Test-Path $_ }

  $appExe = $null
  foreach ($r in $releaseRoots) {
    foreach ($name in @('genshin-music-player.exe', 'Genshin Music Player.exe')) {
      $candidate = Join-Path $r $name
      if (Test-Path $candidate) { $appExe = Get-Item $candidate; break }
    }
    if ($appExe) { break }
  }
  if (-not $appExe) {
    throw "Build completed but the application EXE was not found in target\release or src-tauri\target\release. See $Log"
  }

  $installer = $null
  foreach ($r in $releaseRoots) {
    $nsis = Join-Path $r 'bundle\nsis'
    if (Test-Path $nsis) {
      $installer = Get-ChildItem $nsis -Filter '*.exe' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($installer) { break }
    }
  }
  if (-not $installer) {
    throw "Application EXE exists, but the NSIS installer was not found. See $Log"
  }

  Write-Host "App EXE:   $($appExe.FullName)"
  Write-Host "Installer: $($installer.FullName)"

  Write-Host ""
  Write-Host '=== [4/4] Packaging final release ===' -ForegroundColor Cyan
  $portable = Join-Path $Stage 'portable'
  New-Item -ItemType Directory -Path $portable | Out-Null
  Copy-Item $appExe.FullName (Join-Path $portable 'Genshin Music Player.exe') -Force
  $composerSource = Join-Path $Root 'bundled\composer'
  if (-not (Test-Path $composerSource)) {
    throw "Portable packaging requires bundled\composer, but it was not found."
  }
  Copy-Item $composerSource (Join-Path $portable 'composer') -Recurse -Force

  @"
Genshin Music Player v$Version

Extract the entire ZIP, keep the composer folder next to the EXE, then run "Genshin Music Player.exe".
Do not move or keep only the EXE; the portable build includes runtime resources beside it.

Playback reliability:
- Switch Windows keyboard input to ENG.
- Fully exit Vietnamese input tools such as UniKey or EVKey before playback.
- Keep the selected game/cloud target in the foreground while notes are sent.
"@ | Set-Content (Join-Path $portable 'README.txt') -Encoding UTF8

  $portableZip = Join-Path $Stage "Genshin-Music-Player-v$Version-Windows-x64-portable.zip"
  Compress-Archive -Path (Join-Path $portable '*') -DestinationPath $portableZip -Force
  Copy-Item $installer.FullName (Join-Path $Stage $installer.Name) -Force
  Remove-Item $portable -Recurse -Force

  # Publish atomically only after every required artifact exists.
  if (Test-Path $Release) { Remove-Item $Release -Recurse -Force }
  Move-Item $Stage $Release

  Write-Host ""
  Write-Host '=== BUILD SUCCESS ===' -ForegroundColor Green
  Write-Host "Release folder: $Release"
  Get-ChildItem $Release -File | ForEach-Object {
    Write-Host (" - {0} ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB))
  }
  Write-Host ""
  Write-Host 'You can distribute the installer EXE or the portable ZIP.'
  $exitCode = 0
}
catch {
  Write-Host ""
  Write-Host '=== BUILD FAILED ===' -ForegroundColor Red
  Write-Host $_.Exception.Message -ForegroundColor Red
  Write-Host "Full log: $Log" -ForegroundColor Yellow
  if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue }
  $exitCode = 1
}
finally {
  try { Stop-Transcript | Out-Null } catch {}
}

exit $exitCode
