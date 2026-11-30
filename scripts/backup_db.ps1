<#
.SYNOPSIS
  TeamDesk PostgreSQL Automated Backup Script for Windows (PowerShell 5.1+ / 7+).
.DESCRIPTION
  Runs pg_dump (-Fc -Z 6) inside the Docker Compose postgres container using a binary-safe stream,
  verifies the archive via pg_restore --list, atomically commits the .dump file, and prunes
  backups older than RetentionDays (default: 14).
.EXAMPLE
  pwsh -File scripts/backup_db.ps1
  powershell -ExecutionPolicy Bypass -File scripts/backup_db.ps1 -ComposeFile docker-compose.yml -RetentionDays 30
#>
[CmdletBinding()]
param(
    [string]$BackupDir = "",
    [int]$RetentionDays = -1,
    [string]$ComposeFile = "",
    [string]$Service = "postgres",
    [string]$EnvFile = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $RootDir ".env" }
if (-not $ComposeFile) { $ComposeFile = Join-Path $RootDir "docker-compose.prod.yml" }
if (-not $BackupDir) { $BackupDir = Join-Path $RootDir "backups" }

function Import-DotEnvDefaults {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    $lines = Get-Content -LiteralPath $Path -Encoding utf8
    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) { continue }
        if ($line.StartsWith("export ")) { $line = $line.Substring(7).Trim() }
        $eqIdx = $line.IndexOf("=")
        if ($eqIdx -lt 1) { continue }
        $key = $line.Substring(0, $eqIdx).Trim()
        if ($key -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { continue }
        if (Test-Path -Path "Env:$key") { continue }
        $val = $line.Substring($eqIdx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) -or
            ($val.StartsWith("'") -and $val.EndsWith("'") -and $val.Length -ge 2)) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        Set-Item -Path "Env:$key" -Value $val
    }
}

Import-DotEnvDefaults -Path $EnvFile

$PgUser = if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "teamdesk" }
$PgDb = if ($env:POSTGRES_DB) { $env:POSTGRES_DB } else { "teamdesk" }
if ($RetentionDays -lt 0) {
    $RetentionDays = if ($env:BACKUP_RETENTION_DAYS -and ($env:BACKUP_RETENTION_DAYS -match '^\d+$')) {
        [int]$env:BACKUP_RETENTION_DAYS
    } else {
        14
    }
}

if (-not (Test-Path -LiteralPath $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$Timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$OutFile = Join-Path $BackupDir "teamdesk_${PgDb}_${Timestamp}.dump"
$TmpFile = "${OutFile}.tmp"

function Invoke-BinaryDump {
    param(
        [string]$ComposePath,
        [string]$PgService,
        [string]$User,
        [string]$Database,
        [string]$DestinationPath
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "docker"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $quotedCompose = '"' + $ComposePath.Replace('"', '\"') + '"'
    $psi.Arguments = "compose -f $quotedCompose exec -T $PgService pg_dump -U $User -d $Database -Fc -Z 6 --no-owner --no-privileges"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    if (-not $proc.Start()) {
        throw "Failed to launch docker compose pg_dump process."
    }

    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $fs = [System.IO.File]::Create($DestinationPath)
    try {
        $proc.StandardOutput.BaseStream.CopyTo($fs)
    } finally {
        $fs.Dispose()
    }

    $proc.WaitForExit()
    $stderrText = $stderrTask.GetAwaiter().GetResult()
    if ($proc.ExitCode -ne 0) {
        throw "pg_dump exited with code $($proc.ExitCode): $stderrText"
    }
}

function Test-BackupArchive {
    param(
        [string]$ComposePath,
        [string]$PgService,
        [string]$ArchivePath
    )
    $info = Get-Item -LiteralPath $ArchivePath
    if ($info.Length -lt 32) {
        throw "Backup file is unexpectedly small ($($info.Length) bytes)."
    }

    # Check PostgreSQL custom dump magic bytes ("PGDMP")
    $header = New-Object byte[] 5
    $fs = [System.IO.File]::OpenRead($ArchivePath)
    try {
        $read = $fs.Read($header, 0, 5)
    } finally {
        $fs.Dispose()
    }
    if ($read -ne 5 -or [System.Text.Encoding]::ASCII.GetString($header) -ne "PGDMP") {
        throw "Backup file does not start with valid PostgreSQL custom archive magic header (PGDMP)."
    }

    # Stream archive into container pg_restore --list to verify full table-of-contents integrity
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "docker"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $quotedCompose = '"' + $ComposePath.Replace('"', '\"') + '"'
    $psi.Arguments = "compose -f $quotedCompose exec -T $PgService pg_restore --list"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    if (-not $proc.Start()) {
        throw "Failed to launch pg_restore --list verification process."
    }

    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $inFs = [System.IO.File]::OpenRead($ArchivePath)
    try {
        $inFs.CopyTo($proc.StandardInput.BaseStream)
        $proc.StandardInput.BaseStream.Flush()
    } finally {
        $inFs.Dispose()
        $proc.StandardInput.Close()
    }

    $proc.WaitForExit()
    $null = $stdoutTask.GetAwaiter().GetResult()
    $stderrText = $stderrTask.GetAwaiter().GetResult()
    if ($proc.ExitCode -ne 0) {
        throw "pg_restore --list verification failed (exit $($proc.ExitCode)): $stderrText"
    }
}

try {
    Write-Host "[backup_db] Dumping database '$PgDb' from service '$Service' ($ComposeFile)..."
    Invoke-BinaryDump -ComposePath $ComposeFile -PgService $Service -User $PgUser -Database $PgDb -DestinationPath $TmpFile
    Test-BackupArchive -ComposePath $ComposeFile -PgService $Service -ArchivePath $TmpFile
    Move-Item -LiteralPath $TmpFile -Destination $OutFile -Force
} catch {
    if (Test-Path -LiteralPath $TmpFile) {
        Remove-Item -LiteralPath $TmpFile -Force -ErrorAction SilentlyContinue
    }
    throw
}

$finalSize = (Get-Item -LiteralPath $OutFile).Length
Write-Host "[backup_db] Verified backup written to $OutFile ($finalSize bytes)."

$cutoff = (Get-Date).AddDays(-$RetentionDays)
$expired = @(Get-ChildItem -LiteralPath $BackupDir -File | Where-Object {
    ($_.Name -like "teamdesk_*.dump" -or $_.Name -like "teamdesk_*.sql.gz") -and $_.LastWriteTime -lt $cutoff
})
foreach ($file in $expired) {
    Remove-Item -LiteralPath $file.FullName -Force
}
Write-Host "[backup_db] Retention policy: $RetentionDays days (removed $($expired.Count) expired backup(s))."
