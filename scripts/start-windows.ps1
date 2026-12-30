param(
  [switch]$Rebuild,
  [switch]$Dev,
  [switch]$CreateShortcut,
  [switch]$NoBrowser,
  [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$WebDir = Join-Path $RepoRoot 'web'
$EnvFile = Join-Path $RepoRoot '.env'
$EnvExample = Join-Path $RepoRoot '.env.selfhost.example'
$WebDistIndex = Join-Path $WebDir 'apps\web\dist\index.html'
$ApiDistEntry = Join-Path $WebDir 'apps\api\dist\selfhost.mjs'
$LauncherBat = Join-Path $RepoRoot 'Start-Wyckoff.bat'

function New-DesktopShortcut {
  $desktop = [Environment]::GetFolderPath('Desktop')
  $lnkPath = Join-Path $desktop 'Wyckoff Self-Host.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $LauncherBat
  $shortcut.WorkingDirectory = $RepoRoot
  $shortcut.Description = 'Start Wyckoff Self-Host (US Stocks & Crypto - Gemini & Meta Muse)'
  $shortcut.IconLocation = "$env:SystemRoot\System32\SHELL32.dll,14"
  $shortcut.Save()
  Write-Host "[Wyckoff] Desktop shortcut created: $lnkPath" -ForegroundColor Green
}

function Read-DotEnvValue([string]$Path, [string]$Key, [string]$DefaultValue) {
  if (-not (Test-Path $Path)) { return $DefaultValue }
  foreach ($line in Get-Content -Path $Path -ErrorAction SilentlyContinue) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
    $idx = $trimmed.IndexOf('=')
    if ($idx -le 0) { continue }
    if ($trimmed.Substring(0, $idx).Trim() -eq $Key) {
      $val = $trimmed.Substring($idx + 1).Trim().Trim('"').Trim("'")
      if ($val) { return $val }
    }
  }
  return $DefaultValue
}

function Test-Health([string]$BaseUrl) {
  try {
    $resp = Invoke-RestMethod -Uri "$BaseUrl/api/health" -TimeoutSec 2 -ErrorAction Stop
    return ($resp.status -eq 'ok')
  } catch {
    return $false
  }
}

function Test-BuildStale([string]$OutFile, [string[]]$SourceDirs) {
  if (-not (Test-Path $OutFile)) { return $true }
  $outTime = (Get-Item $OutFile).LastWriteTimeUtc
  foreach ($dir in $SourceDirs) {
    if (-not (Test-Path $dir)) { continue }
    $newer = Get-ChildItem -Path $dir -Recurse -File -Include *.ts,*.tsx,*.js,*.mjs,*.css,*.html,*.json |
      Where-Object { $_.LastWriteTimeUtc -gt $outTime } |
      Select-Object -First 1
    if ($newer) { return $true }
  }
  return $false
}

function Invoke-Pnpm([string[]]$PnpmArgs) {
  Push-Location $WebDir
  try {
    if (Get-Command pnpm -ErrorAction SilentlyContinue) {
      & pnpm @PnpmArgs
    } else {
      & npx --yes pnpm@10.33.2 @PnpmArgs
    }
    if ($LASTEXITCODE -ne 0) { throw "pnpm failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}

if ($CreateShortcut) {
  New-DesktopShortcut
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js >= 20 is required. Install from https://nodejs.org/'
}

if (-not (Test-Path $EnvFile) -and (Test-Path $EnvExample)) {
  Copy-Item -Path $EnvExample -Destination $EnvFile
  Write-Host "[Wyckoff] Created .env from .env.selfhost.example" -ForegroundColor Yellow
  Write-Host "[Wyckoff] Fill Gemini / Meta Muse / TradingView keys in .env or Web /settings." -ForegroundColor Yellow
}

$BindHost = Read-DotEnvValue $EnvFile 'HOST' '127.0.0.1'
$ActivePort = if ($Port -gt 0) { $Port } else { [int](Read-DotEnvValue $EnvFile 'PORT' '8787') }
$OpenHost = if ($BindHost -eq '0.0.0.0') { '127.0.0.1' } else { $BindHost }
$BaseUrl = "http://${OpenHost}:${ActivePort}"

if (-not $Dev -and -not $Rebuild -and (Test-Health $BaseUrl)) {
  Write-Host "[Wyckoff] Already running at $BaseUrl" -ForegroundColor Green
  if (-not $NoBrowser) { Start-Process $BaseUrl }
  exit 0
}

if (-not (Test-Path (Join-Path $WebDir 'node_modules'))) {
  Write-Host '[Wyckoff] Installing web dependencies (first run only)...' -ForegroundColor Cyan
  $env:CI = 'true'
  Invoke-Pnpm @('install', '--frozen-lockfile')
}

$SharedSrc = Join-Path $WebDir 'packages\shared\src'
$ApiSrc = Join-Path $WebDir 'apps\api\src'
$WebSrc = Join-Path $WebDir 'apps\web\src'

if ($Rebuild -or (Test-BuildStale $ApiDistEntry @($ApiSrc, $SharedSrc))) {
  Write-Host '[Wyckoff] Building self-host API bundle...' -ForegroundColor Cyan
  Invoke-Pnpm @('--filter', '@wyckoff/api', 'run', 'build:selfhost')
}

if ($Dev) {
  Write-Host "[Wyckoff] Starting Dev Mode (API: $BaseUrl | Web HMR: http://localhost:5173)" -ForegroundColor Green
  $env:SELFHOST_MODE = 'true'
  $env:HOST = $BindHost
  $env:PORT = "$ActivePort"
  $env:VITE_SELFHOST = 'true'
  $apiProc = Start-Process -FilePath 'node' -ArgumentList "`"$ApiDistEntry`"" -WorkingDirectory $RepoRoot -PassThru -NoNewWindow
  try {
    if (-not $NoBrowser) {
      Start-Job -ScriptBlock {
        param($url)
        Start-Sleep -Seconds 3
        Start-Process $url
      } -ArgumentList 'http://localhost:5173' | Out-Null
    }
    Invoke-Pnpm @('--filter', '@wyckoff/web', 'dev')
  } finally {
    if ($apiProc -and -not $apiProc.HasExited) {
      Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue
    }
  }
  exit 0
}

if ($Rebuild -or (Test-BuildStale $WebDistIndex @($WebSrc, $SharedSrc))) {
  Write-Host '[Wyckoff] Building Web UI (US Stocks & Crypto)...' -ForegroundColor Cyan
  $env:VITE_SELFHOST = 'true'
  Invoke-Pnpm @('--filter', '@wyckoff/web', 'build')
}

$env:SELFHOST_MODE = 'true'
$env:HOST = $BindHost
$env:PORT = "$ActivePort"
$env:SELFHOST_DATA_DIR = Read-DotEnvValue $EnvFile 'SELFHOST_DATA_DIR' (Join-Path $RepoRoot 'data\selfhost')
$env:WEB_DIST_DIR = Join-Path $WebDir 'apps\web\dist'

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host " Wyckoff Self-Host (US Stocks & Crypto - Gemini & Meta Muse)" -ForegroundColor Green
Write-Host " Web UI : $BaseUrl" -ForegroundColor White
Write-Host " Config : $EnvFile" -ForegroundColor DarkGray
Write-Host " Data   : $($env:SELFHOST_DATA_DIR)" -ForegroundColor DarkGray
Write-Host ' Tip    : Edit code -> Ctrl+C -> re-launch (auto-rebuilds)' -ForegroundColor DarkGray
Write-Host ' Dev    : Start-Wyckoff.bat -Dev (live Vite HMR on :5173)' -ForegroundColor DarkGray
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ''

if (-not $NoBrowser) {
  Start-Job -ScriptBlock {
    param($url)
    for ($i = 0; $i -lt 40; $i++) {
      try {
        $r = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 1 -ErrorAction Stop
        if ($r.status -eq 'ok') {
          Start-Process $url
          return
        }
      } catch {}
      Start-Sleep -Milliseconds 500
    }
  } -ArgumentList $BaseUrl | Out-Null
}

Set-Location $RepoRoot
& node $ApiDistEntry
exit $LASTEXITCODE
