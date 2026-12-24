# This file is published as a static asset at:
#   https://machine-memory.jfa.dev/install.ps1

$ErrorActionPreference = "Stop"

$repo = "jfalava/machine-memory"
if ($env:OS -eq "Windows_NT") {
  $platform = "windows"
} else {
  $uname = (& uname -s).Trim()
  $platform = switch ($uname) {
    "Darwin" { "darwin"; break }
    "Linux" { "linux"; break }
    default { throw "Unsupported operating system: $uname" }
  }
}

$legacyDirectory = Join-Path $HOME ".local/bin"
$installDirectory = if ($env:MACHINE_MEMORY_INSTALL_DIR) {
  $env:MACHINE_MEMORY_INSTALL_DIR
} elseif ($platform -eq "windows") {
  Join-Path ([Environment]::GetFolderPath("LocalApplicationData")) "Programs\machine-memory"
} else {
  $legacyDirectory
}

$rawArchitecture = if ($env:PROCESSOR_ARCHITEW6432) {
  $env:PROCESSOR_ARCHITEW6432
} elseif ($env:PROCESSOR_ARCHITECTURE) {
  $env:PROCESSOR_ARCHITECTURE
} else {
  (& uname -m).Trim()
}

$architecture = switch ($rawArchitecture.ToLowerInvariant()) {
  { $_ -in @("amd64", "x86_64") } { "x64"; break }
  { $_ -in @("arm64", "aarch64") } { "arm64"; break }
  default { throw "Unsupported architecture: $rawArchitecture" }
}

if ($platform -eq "darwin" -and $architecture -ne "arm64") {
  throw "Unsupported platform: $platform/$architecture (available: macOS arm64)"
}
if ($platform -eq "windows" -and $architecture -ne "x64") {
  throw "Unsupported platform: $platform/$architecture (available: Windows x64)"
}

$asset = "machine-memory-$platform-$architecture.zip"
$binary = if ($platform -eq "windows") { "machine-memory.exe" } else { "machine-memory" }
$downloadUrl = "https://github.com/$repo/releases/latest/download/$asset"
$checksumsUrl = "https://github.com/$repo/releases/latest/download/checksums.txt"
$temporaryDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("machine-memory-install-" + [Guid]::NewGuid().ToString("N"))
$archive = Join-Path $temporaryDirectory $asset
$checksumsFile = Join-Path $temporaryDirectory "checksums.txt"
$extractedDirectory = Join-Path $temporaryDirectory "extracted"
$temporaryBinary = Join-Path $installDirectory (".$binary." + [Guid]::NewGuid().ToString("N") + ".tmp")

try {
  New-Item -ItemType Directory -Force -Path $extractedDirectory | Out-Null
  Write-Host "Downloading machine-memory for $platform/$architecture..."
  # Windows PowerShell 5.1 redraws its progress bar so often that it slows the
  # download badly. The child scope keeps the setting out of the user's session.
  & {
    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -UseBasicParsing -Uri $downloadUrl -OutFile $archive
    Invoke-WebRequest -UseBasicParsing -Uri $checksumsUrl -OutFile $checksumsFile
  }

  $expectedChecksum = $null
  foreach ($line in Get-Content -LiteralPath $checksumsFile) {
    if ($line -match "^([0-9a-fA-F]{64})\s+\*?(.+)$" -and $Matches[2].Trim() -eq $asset) {
      $expectedChecksum = $Matches[1].ToLowerInvariant()
      break
    }
  }
  if (-not $expectedChecksum) {
    throw "checksums.txt did not contain $asset"
  }
  $actualChecksum = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
  if ($actualChecksum -ne $expectedChecksum) {
    throw "Checksum mismatch for $asset (expected $expectedChecksum, got $actualChecksum). The download may be corrupted or tampered with."
  }

  Expand-Archive -LiteralPath $archive -DestinationPath $extractedDirectory -Force

  $sourceBinary = Join-Path $extractedDirectory $binary
  if (-not (Test-Path -LiteralPath $sourceBinary -PathType Leaf)) {
    throw "Release archive did not contain $binary"
  }

  New-Item -ItemType Directory -Force -Path $installDirectory | Out-Null
  Copy-Item -LiteralPath $sourceBinary -Destination $temporaryBinary -Force
  Move-Item -LiteralPath $temporaryBinary -Destination (Join-Path $installDirectory $binary) -Force

  Write-Host "Installed machine-memory at $(Join-Path $installDirectory $binary)"

  if ($platform -eq "windows" -and -not $env:MACHINE_MEMORY_INSTALL_DIR) {
    # Read the raw registry value: [Environment]::GetEnvironmentVariable would
    # expand entries such as %USERPROFILE%, and writing them back would freeze them.
    $userPath = [string](Get-Item -LiteralPath "HKCU:\Environment").GetValue("Path", "", "DoNotExpandEnvironmentNames")
    $userEntries = @($userPath -split ";" | Where-Object { $_ })
    $expandedEntries = @($userEntries | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd("\") })
    if ($expandedEntries -notcontains $installDirectory) {
      $newUserPath = ($userEntries + $installDirectory) -join ";"
      New-ItemProperty -LiteralPath "HKCU:\Environment" -Name "Path" -Value $newUserPath -PropertyType ExpandString -Force | Out-Null
      # Registry writes do not notify running programs. Setting and clearing a
      # throwaway user variable does, so new terminals see the new PATH.
      $signal = "machine-memory-" + [Guid]::NewGuid().ToString("N")
      [Environment]::SetEnvironmentVariable($signal, "1", "User")
      [Environment]::SetEnvironmentVariable($signal, [NullString]::Value, "User")
      Write-Host "Added $installDirectory to your user PATH."
    }

    # Earlier installers used ~/.local/bin, where a leftover copy could shadow this one.
    $legacyBinary = Join-Path $legacyDirectory $binary
    if (Test-Path -LiteralPath $legacyBinary -PathType Leaf) {
      try {
        Remove-Item -LiteralPath $legacyBinary -Force
        Write-Host "Removed the previous install at $legacyBinary"
      } catch {
        Write-Warning "Could not remove the previous install at ${legacyBinary}: $_ Delete it so it does not run instead of the new one."
      }
    }
  }

  $pathSeparator = [System.IO.Path]::PathSeparator
  $sessionEntries = @($env:PATH -split $pathSeparator | ForEach-Object { $_.TrimEnd("\") })
  if ($sessionEntries -notcontains $installDirectory.TrimEnd("\")) {
    if ($platform -eq "windows" -and -not $env:MACHINE_MEMORY_INSTALL_DIR) {
      $env:PATH = "$($env:PATH.TrimEnd($pathSeparator))$pathSeparator$installDirectory"
    } else {
      Write-Host "Add $installDirectory to your user PATH if it is not already there."
    }
  }
} finally {
  if (Test-Path -LiteralPath $temporaryDirectory) {
    Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $temporaryBinary) {
    Remove-Item -LiteralPath $temporaryBinary -Force -ErrorAction SilentlyContinue
  }
}
