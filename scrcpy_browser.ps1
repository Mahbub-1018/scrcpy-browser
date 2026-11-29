# scrcpy_browser — run scrcpy in a web browser window instead of the desktop window.
# Usage:  .\scrcpy_browser.ps1
#         .\scrcpy_browser.ps1 --wifi 192.168.1.10
#         .\scrcpy_browser.ps1 --serial <device-serial>
# Normal desktop scrcpy is unchanged: run scrcpy.exe (see README.md).
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js is required. Install Node.js LTS from https://nodejs.org/ and try again."
    exit 1
}
if (-not (Test-Path "browser\server.js")) {
    Write-Error "browser\server.js not found. Run this script from the scrcpy-browser folder."
    exit 1
}
& node browser\server.js @Args
