@echo off
rem Runs install.ps1 with PowerShell (also when scripts are blocked by the execution policy).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
