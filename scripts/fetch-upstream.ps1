# Download the official scrcpy release (Windows) — scrcpy + adb + scrcpy-server.
#
# Downloads scrcpy-win64-v5.0.1.zip from the ONLY official source,
# https://github.com/Genymobile/scrcpy, verifies its SHA-256 checksum
# (b12a2c4ee8be317422451fc7dcf8ee20a71b5ea7ef9ad73ddd825a25316227a5),
# and extracts it next to this script, so you get:
#   scrcpy-win64-v5.0.1\scrcpy.exe   (desktop mode: run `scrcpy`)
#   scrcpy-win64-v5.0.1\adb.exe      (used by scrcpy_browser)
#   scrcpy-win64-v5.0.1\scrcpy-server (the on-device server, used by scrcpy_browser)
#
# Usage: right-click -> "Run with PowerShell", or in PowerShell:
#   .\scripts\fetch-upstream.ps1
# To download the 32-bit or ARM64 build instead:
#   .\scripts\fetch-upstream.ps1 -Arch win32
#   .\scripts\fetch-upstream.ps1 -Arch winarm64

param([ValidateSet("win64", "win32", "winarm64")][string]$Arch = "win64")

$ErrorActionPreference = "Stop"
$Version = "5.0.1"
$ZipName = "scrcpy-$Arch-v$Version.zip"
$Url = "https://github.com/Genymobile/scrcpy/releases/download/v$Version/$ZipName"
$ExpectedSha256 = @{
    win64   = "b12a2c4ee8be317422451fc7dcf8ee20a71b5ea7ef9ad73ddd825a25316227a5"
    win32   = "0cb65ebf1bce892fa4d1502d699af0c7a1a7f24d7febcb9ef72894e3f23fc2ad"
    winarm64 = "16c3fc2068df64946f670e3504b4752073ebae47a416a45b46e79a5ab19c689b"
}[$Arch]

$Root = Split-Path -Parent $PSScriptRoot
$ZipPath = Join-Path $Root $ZipName
$ExtractDir = Join-Path $Root "scrcpy-$Arch-v$Version"

if (Test-Path (Join-Path $ExtractDir "scrcpy.exe")) {
    Write-Host "scrcpy $Version ($Arch) is already downloaded at $ExtractDir"
    exit 0
}

Write-Host "Downloading $Url ..."
Invoke-WebRequest -Uri $Url -OutFile $ZipPath

$Actual = (Get-FileHash -Algorithm SHA256 -Path $ZipPath).Hash.ToLower()
if ($Actual -ne $ExpectedSha256) {
    Remove-Item $ZipPath -Force
    throw "SHA-256 mismatch for $ZipName. Got $Actual, expected $ExpectedSha256. The download may be corrupted or tampered with — refusing to use it."
}
Write-Host "SHA-256 OK."

Write-Host "Extracting to $ExtractDir ..."
Expand-Archive -Path $ZipPath -DestinationPath $Root -Force
Remove-Item $ZipPath -Force
Write-Host "Done. You can now run:"
Write-Host "  scrcpy            (desktop window, unchanged)"
Write-Host "  scrcpy_browser    (phone screen in a browser window)"
