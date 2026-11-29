@echo off
REM scrcpy_browser — run scrcpy in a web browser window instead of the desktop window.
REM Usage:  scrcpy_browser
REM         scrcpy_browser --wifi 192.168.1.10
REM         scrcpy_browser --serial <device-serial>
REM Normal desktop scrcpy is unchanged: run scrcpy.exe (see README.md).
setlocal
cd /d %~dp0
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js is required. Install Node.js LTS from https://nodejs.org/ and try again.
    exit /b 1
)
if not exist browser\server.js (
    echo browser\server.js not found. Run this file from the scrcpy-browser folder.
    exit /b 1
)
node browser\server.js %*
