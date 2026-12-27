@echo off
setlocal
cd /d "%~dp0"
start "Cost-Cutter local server" cmd /k "cd /d ""%~dp0"" && npm start"
powershell -NoProfile -Command "$url = 'http://127.0.0.1:8788/'; $deadline = (Get-Date).AddSeconds(20); do { try { Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1 | Out-Null; Start-Process $url; exit 0 } catch { Start-Sleep -Milliseconds 300 } } while ((Get-Date) -lt $deadline); Write-Error 'The local server did not start. Check Node.js and the server window.'; exit 1"
if errorlevel 1 pause
endlocal
