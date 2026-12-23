[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$runtimeDir = Join-Path $projectRoot ".runtime"
$pidFile = Join-Path $runtimeDir "processes.json"
$pgCtl = Join-Path $runtimeDir "postgresql-portable\pgsql\bin\pg_ctl.exe"
$postgresData = Join-Path $runtimeDir "postgresql-data"
$pgIsReady = Join-Path (Split-Path $pgCtl) "pg_isready.exe"

function Test-ProjectService([object]$Entry) {
    $process = Get-Process -Id $Entry.Pid -ErrorAction SilentlyContinue
    if (-not $process -or $process.ProcessName -ne "node") { return $false }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $($Entry.Pid)" -ErrorAction SilentlyContinue
    if (-not $cim -or -not $cim.CommandLine) { return $false }
    return ([string]$cim.CommandLine).IndexOf($projectRoot, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

if (Test-Path -LiteralPath $pidFile) {
    $services = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json

    foreach ($service in $services) {
        $process = Get-Process -Id $service.Pid -ErrorAction SilentlyContinue
        if ($process -and (Test-ProjectService $service)) {
            Stop-Process -Id $service.Pid -Force
            Write-Host ("Menghentikan {0} (PID {1})..." -f $service.Name, $service.Pid)
        } elseif ($process) {
            Write-Host ("Melewati PID {0}: sudah dipakai proses lain, bukan {1}." -f $service.Pid, $service.Name)
        } else {
            Write-Host ("{0} sudah berhenti." -f $service.Name)
        }
    }

    Remove-Item -LiteralPath $pidFile -Force
} else {
    Write-Host "Tidak ada catatan service yang sedang berjalan."
}

# Bersihkan listener web milik stack jika ada proses lama dari sebelum PID file
# dibuat. Pembatasan ke node.exe dan port project mencegah proses lain ikut mati.
$projectPorts = @(3001, 4000, 4001)
$listeners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in $projectPorts }

foreach ($listener in $listeners) {
    $process = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq "node") {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        Write-Host ("Menghentikan listener Node port {0} (PID {1})..." -f $listener.LocalPort, $process.Id)
    }
}

if ((Test-Path -LiteralPath $pgCtl) -and (Test-Path -LiteralPath $postgresData)) {
    & $pgCtl status -D $postgresData *> $null
    $postgresReady = ($LASTEXITCODE -eq 0)
    if (-not $postgresReady -and (Test-Path -LiteralPath $pgIsReady)) {
        & $pgIsReady -h 127.0.0.1 -p 5432 *> $null
        $postgresReady = ($LASTEXITCODE -eq 0)
    }
    if ($postgresReady) {
        Write-Host "Menghentikan PostgreSQL..."
        & $pgCtl stop -D $postgresData -m fast -w
        if ($LASTEXITCODE -ne 0) {
            throw "PostgreSQL gagal dihentikan."
        }
    } else {
        Write-Host "PostgreSQL sudah berhenti."
    }
}

Write-Host "Semua server lokal sudah dihentikan."
