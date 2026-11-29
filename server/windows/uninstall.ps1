# Fanshelf for Windows: remove the autostart and stop Fanshelf.
# Your library in %LOCALAPPDATA%\Fanshelf is kept - delete that folder yourself if you want it gone.
$ErrorActionPreference = "Stop"
$Lnk = Join-Path ([Environment]::GetFolderPath("Startup")) "Fanshelf.lnk"
if (Test-Path $Lnk) { Remove-Item $Lnk; Write-Host "Autostart removed." } else { Write-Host "No autostart found." }
$procs = Get-CimInstance Win32_Process -Filter "Name like 'python%'" | Where-Object { $_.CommandLine -like "*fanshelf.py*" }
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
if ($procs) { Write-Host "Fanshelf stopped." }
Write-Host "Your library is still in $(Join-Path $env:LOCALAPPDATA 'Fanshelf')."
