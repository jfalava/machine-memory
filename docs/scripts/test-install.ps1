# Installs the latest release with docs/public/install.ps1 on real Windows.
# It rewrites the user PATH and replaces the installed binary, so it runs only in CI.

$ErrorActionPreference = "Stop"

if (-not $env:CI) {
  throw "This test changes your user PATH and your machine-memory install. Run it in CI."
}

$installer = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot "../public/install.ps1")
$installed = Join-Path $env:LOCALAPPDATA "Programs\machine-memory"
$legacy = Join-Path $HOME ".local\bin"
$legacyBinary = Join-Path $legacy "machine-memory.exe"
$neighbor = Join-Path $legacy "neighbor.exe"
$originalPath = "%USERPROFILE%\bin;C:\Tools;"

function Assert-Equal($Expected, $Actual, $Name) {
  if ($Expected -cne $Actual) { throw "${Name}: expected [$Expected], got [$Actual]" }
  Write-Host "ok: $Name"
}

function Get-RawUserPath {
  (Get-Item -LiteralPath "HKCU:\Environment").GetValue("Path", "", "DoNotExpandEnvironmentNames")
}

# Same as `irm ... | iex`, which is how people run it.
function Invoke-Installer { Invoke-Expression $installer }

New-Item -ItemType Directory -Force -Path $legacy | Out-Null
Set-Content -LiteralPath $legacyBinary -Value "old"
Set-Content -LiteralPath $neighbor -Value "other"
New-ItemProperty -LiteralPath "HKCU:\Environment" -Name "Path" -Value $originalPath -PropertyType ExpandString -Force | Out-Null

# A custom directory leaves PATH and the old copy alone.
$custom = Join-Path $env:RUNNER_TEMP "custom install"
$env:MACHINE_MEMORY_INSTALL_DIR = $custom
Invoke-Installer
$env:MACHINE_MEMORY_INSTALL_DIR = $null
Assert-Equal $true (Test-Path -LiteralPath (Join-Path $custom "machine-memory.exe")) "custom directory has the binary"
Assert-Equal $originalPath (Get-RawUserPath) "custom directory leaves the user PATH alone"
Assert-Equal $true (Test-Path -LiteralPath $legacyBinary) "custom directory leaves the old copy alone"

# An old copy that is in use does not fail the install.
$lock = [System.IO.File]::Open($legacyBinary, "Open", "Read", "None")
try { Invoke-Installer } finally { $lock.Dispose() }
Assert-Equal $true (Test-Path -LiteralPath $legacyBinary) "locked old copy stays"
$expectedPath = "%USERPROFILE%\bin;C:\Tools;$installed"
Assert-Equal $expectedPath (Get-RawUserPath) "user PATH keeps its entries unexpanded and gains the folder"
Assert-Equal "ExpandString" ([string](Get-Item -LiteralPath "HKCU:\Environment").GetValueKind("Path")) "user PATH stays REG_EXPAND_SZ"
Assert-Equal (Join-Path $installed "machine-memory.exe") (Get-Command machine-memory).Source "current session finds the new binary"

# Running it again replaces the binary, removes the old copy and adds no second entry.
Invoke-Installer
Assert-Equal $expectedPath (Get-RawUserPath) "second run leaves the user PATH alone"
Assert-Equal $false (Test-Path -LiteralPath $legacyBinary) "old copy is removed"
Assert-Equal $true (Test-Path -LiteralPath $neighbor) "other files next to the old copy stay"

# A new terminal builds PATH from the registry.
$env:PATH = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
Assert-Equal (Join-Path $installed "machine-memory.exe") (Get-Command machine-memory).Source "registry PATH finds the new binary"
$version = & machine-memory --version
Assert-Equal 0 $LASTEXITCODE "installed binary runs ($version)"
