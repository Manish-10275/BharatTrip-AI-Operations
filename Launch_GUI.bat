@echo off
setlocal
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0backend\server.ps1" -Port 8787
timeout /t 1 /nobreak >nul
set "APP_URL=http://localhost:8787/prototype/index.html"
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --app="%APP_URL%" --window-size=1400,900
) else (
    start "" "%APP_URL%"
)
