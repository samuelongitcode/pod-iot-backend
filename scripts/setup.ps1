# One-command installation of the POD IoT platform on Windows (Docker Desktop). Same steps as setup.sh.
#
#   Double-click scripts\setup.cmd                    install (or: powershell -ExecutionPolicy Bypass -File scripts\setup.ps1)
#   scripts\setup.cmd -Check                          only check this computer (Docker, ports, disk); changes nothing
#   scripts\setup.cmd -DemoData                       ... then load demo data (8 devices, 24 h of readings, alerts)
#   scripts\setup.cmd -Test                           ... then run the automated tests (separate test database)
#   scripts\setup.cmd -Reset                          delete this installation (containers, data, .env) and install again
#   scripts\setup.cmd -AdminEmail you@company.com     choose the admin login (first run only)
#   scripts\setup.cmd -ApiPort 9000 -SimulatorPort 9001   other ports (first run only)
#
# Safe to run again: .env, passwords and data are kept. Troubleshooting: docs\INSTALL.md
param(
  [switch]$Check,
  [switch]$DemoData,
  [switch]$Test,
  [switch]$Reset,
  [switch]$Yes,
  [string]$AdminEmail = 'admin@example.com',
  [int]$ApiPort = 8780,
  [int]$SimulatorPort = 8781
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$Log = '.setup.log'
$Creds = '.setup-credentials'

function Say($m)  { Write-Host "==> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "  OK   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  WARN $m" -ForegroundColor Yellow }
function Die($m, $fix) {
  Write-Host ""
  Write-Host "ERROR: $m" -ForegroundColor Red
  if ($fix) { Write-Host "Fix:   $fix" -ForegroundColor White }
  Write-Host "More help: docs\INSTALL.md"
  exit 1
}
# Runs a command line through cmd so Docker's progress output on stderr never stops PowerShell; output goes to $Log.
function Run($cmdline) {
  cmd /c "$cmdline > `"$Log`" 2>&1"
  return $LASTEXITCODE
}
function Diagnose($file) {
  $t = if (Test-Path $file) { Get-Content $file -Raw } else { '' }
  if ($t -match 'port is already allocated|address already in use|only one usage of each socket') {
    Write-Host "Fix: a port is used by another program: scripts\setup.cmd -Reset  then  scripts\setup.cmd -ApiPort 9780 -SimulatorPort 9781" }
  if ($t -match 'password authentication failed') {
    Write-Host "Fix: an old database from an earlier install has another password. Start clean: scripts\setup.cmd -Reset" }
  if ($t -match 'no space left on device') {
    Write-Host "Fix: Docker's disk is full: Docker Desktop > Settings > Resources (more disk), or run: docker system prune -a" }
  if ($t -match 'image ".*": already exists') {
    Write-Host "Fix: an older copy of this project built one image three times at once. Run: git pull   then run again." }
  if ($t -match 'pull access denied|repository does not exist') {
    Write-Host "Fix: update Docker Desktop (docker compose version 2.20 or newer), then run again." }
  if ($t -match 'TLS handshake timeout|i/o timeout|failed to resolve source metadata|ENOTFOUND|EAI_AGAIN|name resolution') {
    Write-Host "Fix: no internet access while downloading. Check network / proxy / VPN, then run again." }
  if ($t -match 'error during connect|pipe/docker_engine|docker daemon is not running|Cannot connect to the Docker daemon') {
    Write-Host "Fix: start Docker Desktop and wait until it shows 'Engine running', then run again." }
  if ($t -match 'exit code: 137|out of memory|heap out of memory') {
    Write-Host "Fix: give Docker at least 2 GB memory: Docker Desktop > Settings > Resources." }
  if ($t -match 'exec format error') {
    Write-Host "Fix: run: docker compose build --no-cache   then run again." }
}
function PortBusy([int]$p) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $r = $c.BeginConnect('127.0.0.1', $p, $null, $null); $busy = $r.AsyncWaitHandle.WaitOne(300) -and $c.Connected; return $busy }
  catch { return $false } finally { $c.Close() }
}
function FreePort([int]$p) { while (PortBusy $p) { $p++ }; return $p }
function RandHex([int]$bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return -join ($b | ForEach-Object { $_.ToString('x2') })
}
function ReadEnv { if (Test-Path .env) { return [System.IO.File]::ReadAllText((Resolve-Path .env)) -replace "`r", '' } return '' }
function WriteEnv($text) { [System.IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), ($text -replace "`r", ''), (New-Object System.Text.UTF8Encoding($false))) }
function SetEnvValue([string]$text, [string]$key, [string]$value) {
  $line = "$key=$value"
  if ($text -match "(?m)^$([regex]::Escape($key))=.*$") { return [regex]::Replace($text, "(?m)^$([regex]::Escape($key))=.*$", $line.Replace('$', '$$')) }
  if (-not $text.EndsWith("`n")) { $text += "`n" }
  return $text + $line + "`n"
}
function GetEnvValue([string]$key, $default) {
  $m = [regex]::Match((ReadEnv), "(?m)^$([regex]::Escape($key))=(.*)$")
  if ($m.Success -and $m.Groups[1].Value) { return $m.Groups[1].Value.Trim() } return $default
}

# ---------------------------------------------------------------- requirements
Say 'Checking this computer'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Die 'Docker is not installed' 'install Docker Desktop: https://docs.docker.com/desktop/install/windows-install/ (it asks to enable WSL2), restart, run again'
}
Ok ("docker found: " + (docker --version))
cmd /c "docker compose version > nul 2>&1"
if ($LASTEXITCODE -ne 0) { Die 'Docker Compose v2 is missing' 'update Docker Desktop to the latest version' }
Ok ("compose: " + (cmd /c "docker compose version"))
if ((Run 'docker info') -ne 0) {
  Die 'Docker Desktop is installed but not running' "start Docker Desktop, wait until it shows 'Engine running' (first start can take a few minutes), then run again"
}
Ok 'Docker is running'
$drive = (Get-Location).Drive
if ($drive -and $drive.Free -lt 3GB) { Warn ("only {0:N1} GB free on {1}: the first build needs about 3-4 GB" -f ($drive.Free / 1GB), $drive.Name) }
elseif ($drive) { Ok ("disk space: {0:N0} GB free" -f ($drive.Free / 1GB)) }

$existingStack = (cmd /c "docker compose ps -q 2> nul") | Select-Object -First 1
$existingVolume = (cmd /c "docker volume ls -q 2> nul") | Where-Object { $_ -eq 'pod-iot_pgdata' }

if ($Check) {
  foreach ($p in @((GetEnvValue 'API_PORT' $ApiPort), (GetEnvValue 'SIMULATOR_PORT' $SimulatorPort))) {
    if (PortBusy ([int]$p)) {
      if ($existingStack) { Ok "port $p is used by this installation" } else { Warn "port $p is used by another program (the install picks the next free one)" }
    } else { Ok "port $p is free" }
  }
  if ($existingVolume -and -not (Test-Path .env)) { Warn 'an old database exists without .env: install with -Reset' }
  Write-Host ''; Say 'Check finished. Install with: scripts\setup.cmd'
  exit 0
}

# ---------------------------------------------------------------- reset
if ($Reset) {
  if (-not $Yes) {
    $a = Read-Host 'This deletes the POD IoT containers, its database (all devices and readings) and .env. Type yes'
    if ($a -ne 'yes') { Die 'reset cancelled' }
  }
  Say 'Removing the old installation'
  Run 'docker compose --profile test down -v --remove-orphans' | Out-Null
  Remove-Item -Force -ErrorAction SilentlyContinue .env, $Creds
  $existingStack = $null; $existingVolume = $null
}

# ---------------------------------------------------------------- .env (first run only)
if (-not (Test-Path .env)) {
  if ($existingVolume) { Die "an earlier installation's database still exists, but .env (its passwords) is gone" 'start clean with: scripts\setup.cmd -Reset' }
  Say 'Creating .env with random secrets'
  $envText = [System.IO.File]::ReadAllText((Resolve-Path .env.example)) -replace "`r", ''
  $db = RandHex 24
  $api = FreePort $ApiPort
  $sim = $SimulatorPort; if ($sim -eq $api) { $sim = $api + 1 }
  $sim = FreePort $sim; if ($sim -eq $api) { $sim = FreePort ($api + 1) }
  if ($api -ne $ApiPort) { Warn "port $ApiPort is busy: the API will use $api" }
  if ($sim -ne $SimulatorPort) { Warn "port $SimulatorPort is busy: the simulator will use $sim" }
  $adminPw = RandHex 12; $opPw = RandHex 12; $viewPw = RandHex 12
  $values = [ordered]@{
    POSTGRES_PASSWORD = $db
    DATABASE_URL = "postgresql://pod_iot:$db@localhost:5432/pod_iot?schema=public"
    JWT_ACCESS_SECRET = (RandHex 48); DEVICE_KEY_PEPPER = (RandHex 48); NOTIFY_SIGNING_KEY = (RandHex 48)
    API_PORT = "$api"; SIMULATOR_PORT = "$sim"
    SEED_ADMIN_EMAIL = $AdminEmail; SEED_ADMIN_PASSWORD = $adminPw
    SEED_OPERATOR_EMAIL = 'operator@example.com'; SEED_OPERATOR_PASSWORD = $opPw
    SEED_VIEWER_EMAIL = 'viewer@example.com'; SEED_VIEWER_PASSWORD = $viewPw
  }
  foreach ($k in $values.Keys) { $envText = SetEnvValue $envText $k $values[$k] }
  WriteEnv $envText
  $now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  $credText = "# POD IoT logins created by scripts\setup.ps1 on $now. Keep private; delete after saving them elsewhere.`n" +
    "ADMIN     $AdminEmail  $adminPw`nOPERATOR  operator@example.com  $opPw`nVIEWER    viewer@example.com  $viewPw`n"
  [System.IO.File]::WriteAllText((Join-Path (Get-Location) $Creds), $credText, (New-Object System.Text.UTF8Encoding($false)))
} else {
  Say 'Keeping the existing .env'
  $envText = ReadEnv
  if ($envText -notmatch '(?m)^NOTIFY_SIGNING_KEY=') { $envText = SetEnvValue $envText 'NOTIFY_SIGNING_KEY' (RandHex 48) }
  WriteEnv $envText
  if ($envText -match '(?m)^(JWT_ACCESS_SECRET|DEVICE_KEY_PEPPER|NOTIFY_SIGNING_KEY|POSTGRES_PASSWORD)=(replace-with|change-me)') {
    Die '.env still contains placeholders' 'edit .env, or run: scripts\setup.cmd -Reset'
  }
}
$ApiPort = [int](GetEnvValue 'API_PORT' 8780)
$SimulatorPort = [int](GetEnvValue 'SIMULATOR_PORT' 8781)

# ---------------------------------------------------------------- build + start
Say 'Building images and starting database, migrations, API, worker and simulator'
Write-Host "    (the first build downloads about 1 GB and takes 3-10 minutes; output goes to $Log)"
if ((Run 'docker compose up -d --build') -ne 0) {
  Write-Host ''; Get-Content $Log -Tail 25; Write-Host ''
  Diagnose $Log
  Die "starting the containers failed (output above, full log in $Log)"
}

Say "Waiting for the API to be ready on port $ApiPort"
$ready = $false
for ($i = 1; $i -le 100; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$ApiPort/health/ready"
    if ($r.StatusCode -eq 200) { $ready = $true; break }
  } catch { }
  $state = (cmd /c "docker compose ps -a --format ""{{.Service}} {{.State}} {{.ExitCode}}"" 2> nul") | Where-Object { $_ -like 'migrate *' }
  if (($state -like 'migrate exited*' -and $state -ne 'migrate exited 0') -or $i -eq 100) { break }
  Start-Sleep -Seconds 3
}
if (-not $ready) {
  cmd /c "docker compose ps -a"
  Run 'docker compose logs --tail 40 migrate api' | Out-Null
  Copy-Item $Log "$Log.services" -Force
  Get-Content "$Log.services" -Tail 40; Write-Host ''
  Diagnose "$Log.services"
  Die "the API did not start (logs above, also in $Log.services)"
}
Say 'API is ready'

if ($Test) {
  Say 'Running the automated tests (separate <db>_test database, never your data)'
  cmd /c "docker compose --profile test run --rm --build test"
}
if ($DemoData) {
  Say 'Loading demo data (replaces all devices, readings and alerts)'
  cmd /c "docker compose exec -T api node dist/database/demo-data.js --reset"
}

# ---------------------------------------------------------------- summary
Write-Host ''
Write-Host 'POD IoT is running.' -ForegroundColor Green
Write-Host "  Dashboard        http://localhost:$ApiPort/admin"
Write-Host "  API (Swagger)    http://localhost:$ApiPort/docs"
Write-Host "  API base URL     http://localhost:$ApiPort/api/v1"
Write-Host "  Health           http://localhost:$ApiPort/health/ready"
Write-Host "  Device simulator http://localhost:$SimulatorPort"
Write-Host ''
if (Test-Path $Creds) {
  Write-Host "Logins (also saved in $Creds):"
  Get-Content $Creds | Where-Object { $_ -notlike '#*' } | ForEach-Object { Write-Host "  $_" }
}
Write-Host ''
Write-Host 'Demo data: scripts\setup.cmd -DemoData     Stop: docker compose down     Start again: docker compose up -d'
