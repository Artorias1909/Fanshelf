# Fanshelf for Windows: start automatically when you sign in (no admin rights needed).
#
#   Double-click install.bat - or in PowerShell:  .\install.ps1 [-Port 7341] [-NoAutoReload] [-NoOpen]
#
# What it does:
#   - finds Python 3.9 or newer (py launcher or python.exe)
#   - stops a running Fanshelf, puts a shortcut "Fanshelf" into your Startup folder and starts it right away
#     (without a console window, via pythonw.exe)
#   - with auto-reload (default) Fanshelf restarts by itself when you update the files in this folder
# Your library lives in %LOCALAPPDATA%\Fanshelf and is never touched. Undo with uninstall.bat.
param(
    [int]$Port = $(if ($env:FANSHELF_PORT) { [int]$env:FANSHELF_PORT } else { 7341 }),
    [switch]$NoAutoReload,
    [switch]$NoOpen
)
$ErrorActionPreference = "Stop"
$Src = Split-Path -Parent $PSScriptRoot
$Script = Join-Path $Src "fanshelf.py"
$Version = (Select-String -Path (Join-Path $Src "core\__init__.py") -Pattern '^VERSION = "(.*)"').Matches[0].Groups[1].Value

function Get-PythonExe {
    # "py -3" is the launcher from python.org, "python" also covers the Microsoft Store version
    foreach ($candidate in @("py -3", "python")) {
        $parts = $candidate -split " "
        if (-not (Get-Command $parts[0] -ErrorAction SilentlyContinue)) { continue }
        $pyArgs = @($parts | Select-Object -Skip 1) + @("-c", "import sys; print(sys.executable if sys.version_info >= (3, 9) else '')")
        try { $out = & $parts[0] @pyArgs 2>$null } catch { continue }
        if ($LASTEXITCODE -eq 0 -and $out) {
            $exe = ($out | Select-Object -Last 1).Trim()
            if ($exe -and (Test-Path $exe)) { return $exe }
        }
    }
    return $null
}

$Python = Get-PythonExe
if (-not $Python) {
    Write-Host "Python 3.9 or newer was not found." -ForegroundColor Red
    Write-Host "Install it from https://www.python.org/downloads/ (tick 'Add python.exe to PATH')"
    Write-Host "or with:  winget install Python.Python.3.12   - then run install.bat again."
    exit 1
}
$Pythonw = Join-Path (Split-Path $Python) "pythonw.exe"
if (-not (Test-Path $Pythonw)) { $Pythonw = $Python }
$ArgLine = "`"$Script`" --quiet --port $Port"
if (-not $NoAutoReload) { $ArgLine += " --auto-reload" }

# stop old instances (manual starts too) so the port is free
Get-CimInstance Win32_Process -Filter "Name like 'python%'" |
    Where-Object { $_.CommandLine -like "*fanshelf.py*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1

# shortcut in the Startup folder: starts Fanshelf when you sign in
$Startup = [Environment]::GetFolderPath("Startup")
$Lnk = Join-Path $Startup "Fanshelf.lnk"
$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($Lnk)
$Shortcut.TargetPath = $Pythonw
$Shortcut.Arguments = $ArgLine
$Shortcut.WorkingDirectory = $Src
$Shortcut.Description = "Fanshelf - local fanfiction library"
$Shortcut.WindowStyle = 7
$Shortcut.Save()

Start-Process -FilePath $Pythonw -ArgumentList $ArgLine -WorkingDirectory $Src -WindowStyle Hidden

# check that really this version answers on the port
$Running = $null
for ($i = 0; $i -lt 30 -and -not $Running; $i++) {
    Start-Sleep -Milliseconds 500
    try { $Running = (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2).version } catch { }
}
$Data = Join-Path $env:LOCALAPPDATA "Fanshelf"
if ($Running -eq $Version) {
    Write-Host "Fanshelf $Running is running: http://127.0.0.1:$Port/" -ForegroundColor Green
    Write-Host "Starts automatically when you sign in (shortcut: $Lnk)."
    Write-Host "Library and settings: $Data"
    if (-not $NoOpen) { Start-Process "http://127.0.0.1:$Port/" }
} elseif ($Running) {
    Write-Host "Port $Port answers with version $Running instead of $Version - another program or an old copy is running there." -ForegroundColor Yellow
    exit 1
} else {
    Write-Host "Fanshelf did not start. Details: $Data\fanshelf.log" -ForegroundColor Red
    Write-Host "Or start it by hand to see the error:  `"$Python`" `"$Script`""
    exit 1
}
