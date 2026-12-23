[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$runtimeDir = Join-Path $projectRoot ".runtime"
$logDir = Join-Path $runtimeDir "runtime-logs"
$pidFile = Join-Path $runtimeDir "processes.json"
$postgresBin = Join-Path $runtimeDir "postgresql-portable\pgsql\bin"
$postgresData = Join-Path $runtimeDir "postgresql-data"
$pgCtl = Join-Path $postgresBin "pg_ctl.exe"
$pgIsReady = Join-Path $postgresBin "pg_isready.exe"
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$npmExe = (Get-Command npm.cmd -ErrorAction Stop).Source

function Test-TrackedService([object]$Entry) {
    $process = Get-Process -Id $Entry.Pid -ErrorAction SilentlyContinue
    if (-not $process -or $process.ProcessName -ne "node") { return $false }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $($Entry.Pid)" -ErrorAction SilentlyContinue
    if (-not $cim -or -not $cim.CommandLine) { return $false }
    $hint = if ($Entry.CommandHint) { [string]$Entry.CommandHint } else { [string]$Entry.Name }
    $commandLine = [string]$cim.CommandLine
    return $commandLine.IndexOf($projectRoot, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
           $commandLine.IndexOf($hint, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

if (-not (Test-Path -LiteralPath $pgCtl)) {
    throw "PostgreSQL portable tidak ditemukan di $pgCtl"
}

if (-not (Test-Path -LiteralPath $postgresData)) {
    throw "Data PostgreSQL tidak ditemukan di $postgresData"
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$postgresReady = $false
& $pgCtl status -D $postgresData *> $null
if ($LASTEXITCODE -eq 0) {
    $postgresReady = $true
} elseif (Test-Path -LiteralPath $pgIsReady) {
    & $pgIsReady -h 127.0.0.1 -p 5432 *> $null
    $postgresReady = ($LASTEXITCODE -eq 0)
}
if (-not $postgresReady) {
    Write-Host "Menyalakan PostgreSQL..."
    & $pgCtl start -D $postgresData -l (Join-Path $postgresData "server.log") -w
    if ($LASTEXITCODE -ne 0) {
        throw "PostgreSQL gagal dinyalakan. Cek .runtime\postgresql-data\server.log"
    }
} else {
    Write-Host "PostgreSQL sudah berjalan."
}

if (Test-Path -LiteralPath $pidFile) {
    $oldProcesses = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
    $stillRunning = @($oldProcesses | Where-Object { Test-TrackedService $_ })
    if ($stillRunning.Count -eq @($oldProcesses).Count -and $stillRunning.Count -gt 0) {
        Write-Host "Service lokal sudah berjalan:"
        $stillRunning | ForEach-Object { Write-Host ("  {0} (PID {1})" -f $_.Name, $_.Pid) }
        Write-Host "Dashboard: http://localhost:3001"
        exit 0
    }
    Remove-Item -LiteralPath $pidFile -Force
}

$databaseLine = Get-Content -LiteralPath (Join-Path $projectRoot ".env") |
    Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
if (-not $databaseLine) { throw "DATABASE_URL tidak ditemukan di .env" }
$databaseUrl = ($databaseLine -split '=', 2)[1].Trim()
$shadowUrl = $databaseUrl -replace '/[^/?]+(?=\?|$)', '/solanahunter_shadow'

Write-Host "Menyiapkan migration database utama..."
& $npmExe run migrate -w db
if ($LASTEXITCODE -ne 0) { throw "Migration database utama gagal" }
$oldPreserveSeed = [Environment]::GetEnvironmentVariable("SEED_PRESERVE_EXISTING", "Process")
try {
    [Environment]::SetEnvironmentVariable("SEED_PRESERVE_EXISTING", "true", "Process")
    & $npmExe run seed -w db
    if ($LASTEXITCODE -ne 0) { throw "Seed database utama gagal" }
} finally {
    [Environment]::SetEnvironmentVariable("SEED_PRESERVE_EXISTING", $oldPreserveSeed, "Process")
}

Write-Host "Menyiapkan database shadow A1..."
$oldShadowUrl = [Environment]::GetEnvironmentVariable("A1_SHADOW_DATABASE_URL", "Process")
$oldOverrideUrl = [Environment]::GetEnvironmentVariable("DATABASE_URL_OVERRIDE", "Process")
$oldPreserveSeed = [Environment]::GetEnvironmentVariable("SEED_PRESERVE_EXISTING", "Process")
try {
    [Environment]::SetEnvironmentVariable("A1_SHADOW_DATABASE_URL", $shadowUrl, "Process")
    & $npmExe run prepare:shadow -w db
    if ($LASTEXITCODE -ne 0) { throw "Pembuatan database shadow gagal" }
    [Environment]::SetEnvironmentVariable("DATABASE_URL_OVERRIDE", $shadowUrl, "Process")
    [Environment]::SetEnvironmentVariable("SEED_PRESERVE_EXISTING", "true", "Process")
    & $npmExe run migrate -w db
    if ($LASTEXITCODE -ne 0) { throw "Migration database shadow gagal" }
    & $npmExe run seed -w db
    if ($LASTEXITCODE -ne 0) { throw "Seed database shadow gagal" }
} finally {
    [Environment]::SetEnvironmentVariable("A1_SHADOW_DATABASE_URL", $oldShadowUrl, "Process")
    [Environment]::SetEnvironmentVariable("DATABASE_URL_OVERRIDE", $oldOverrideUrl, "Process")
    [Environment]::SetEnvironmentVariable("SEED_PRESERVE_EXISTING", $oldPreserveSeed, "Process")
}

$services = @(
    @{ Name = "api";        WorkDir = "api";        Script = "api\dist\index.js"; Env = @{ A1_SHADOW_DATABASE_URL = $shadowUrl } },
    @{ Name = "dashboard";  WorkDir = "dashboard";  Script = "node_modules\next\dist\bin\next"; Args = @("start", "-p", "3001") },
    @{ Name = "collector";  WorkDir = "collector";  Script = "collector\dist\index.js"; Env = @{ A1_ENGINE_ENABLED = "true" } },
    @{ Name = "engine";     WorkDir = "engine";     Script = "engine\dist\worker\index.js" },
    @{ Name = "simulator";  WorkDir = "simulator";  Script = "simulator\dist\worker\index.js" },
    @{ Name = "a1-engine";  WorkDir = "a1-engine";  Script = "a1-engine\dist\worker\index.js"; Env = @{
        A1_ENGINE_ENABLED = "true"; A1_FEED_SOURCE = "broad"; A1_SHADOW_MODE = "true"; A1_SHADOW_DATABASE_URL = $shadowUrl
    } }
)

$started = @()

try {
    foreach ($service in $services) {
        $scriptPath = Join-Path $projectRoot $service.Script
        if (-not (Test-Path -LiteralPath $scriptPath)) {
            throw "Build $($service.Name) tidak ditemukan: $scriptPath. Jalankan npm run build --workspaces --if-present"
        }

        $arguments = @($scriptPath)
        if ($service.Args) {
            $arguments += $service.Args
        }

        $savedEnv = @{}
        try {
            if ($service.Env) {
                foreach ($key in $service.Env.Keys) {
                    $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
                    [Environment]::SetEnvironmentVariable($key, [string]$service.Env[$key], "Process")
                }
            }
            $process = Start-Process `
                -FilePath $nodeExe `
                -ArgumentList $arguments `
                -WorkingDirectory (Join-Path $projectRoot $service.WorkDir) `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $logDir "$($service.Name).out.log") `
                -RedirectStandardError (Join-Path $logDir "$($service.Name).err.log") `
                -PassThru
        } finally {
            foreach ($key in $savedEnv.Keys) {
                [Environment]::SetEnvironmentVariable($key, $savedEnv[$key], "Process")
            }
        }

        $started += [pscustomobject]@{
            Name = $service.Name
            Pid = $process.Id
            CommandHint = $service.Script
        }

        Write-Host ("Menyalakan {0} (PID {1})..." -f $service.Name, $process.Id)
    }

    $started | ConvertTo-Json | Set-Content -LiteralPath $pidFile -Encoding UTF8
    Start-Sleep -Seconds 18

    $failed = @($started | Where-Object { -not (Get-Process -Id $_.Pid -ErrorAction SilentlyContinue) })
    if ($failed.Count -gt 0) {
        $names = ($failed.Name -join ", ")
        throw "Service gagal hidup: $names. Cek log di .runtime\runtime-logs"
    }
} catch {
    foreach ($entry in $started) {
        Stop-Process -Id $entry.Pid -Force -ErrorAction SilentlyContinue
    }
    throw
}

Write-Host ""
Write-Host "Semua service berjalan."
Write-Host "Dashboard : http://localhost:3001"
Write-Host "API       : http://localhost:4000"
Write-Host "Collector : http://localhost:4001/health"
Write-Host "Log       : .runtime\runtime-logs"
Write-Host "Stop      : .\stop-local.ps1"
