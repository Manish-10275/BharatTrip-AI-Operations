@echo off
setlocal
set "APP_URL=file:///%~dp0prototype/index.html"
set "APP_URL=%APP_URL:\=/%"
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --app="%APP_URL%" --window-size=1400,900
) else (
    start "" "%~dp0prototype\index.html"
)
