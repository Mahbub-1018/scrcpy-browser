@echo off
REM scrcpy — normal desktop window (unchanged upstream scrcpy).
REM This is just a shortcut to the official scrcpy.exe downloaded by
REM scripts\fetch-upstream.ps1. All arguments are passed through.
REM Usage:  scrcpy
REM         scrcpy --serial <device-serial>
setlocal
cd /d %~dp0
for %%F in (scrcpy-win64-v5.0.1\scrcpy.exe scrcpy-win32-v5.0.1\scrcpy.exe scrcpy-winarm64-v5.0.1\scrcpy.exe) do (
    if exist %%F (
        "%%F" %*
        exit /b %errorlevel%
    )
)
echo scrcpy.exe not found. Run scripts\fetch-upstream.ps1 first to download the official scrcpy release.
exit /b 1
