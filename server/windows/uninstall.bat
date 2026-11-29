@echo off
rem Runs uninstall.ps1 with PowerShell (also when scripts are blocked by the execution policy).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
echo.
pause
