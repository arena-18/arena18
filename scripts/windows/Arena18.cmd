@echo off
rem Starts Arena 18 and opens it in the browser (install.ps1 puts a shortcut to this in the Start menu). The app runs in
rem this window: closing it stops the app, and with it break-even, the trail and clearing leftover orders.
setlocal
title Arena 18 (closing this window stops the app)
cd /d "%~dp0..\.."
set PORT=3000
if exist .port set /p PORT=<.port
set NEXT_TELEMETRY_DISABLED=1
if exist ".node\node.exe" set "PATH=%CD%\.node;%PATH%"

rem Already running: only open it
curl.exe -fs -o nul --max-time 2 http://127.0.0.1:%PORT%/ && (
  start "" http://127.0.0.1:%PORT%/
  exit /b 0
)

rem The browser opens once the app answers
if not defined ARENA18_QUIET if not defined SINKTRADES_QUIET start "" /min cmd /c "for /l %%i in (1,1,60) do (curl.exe -fs -o nul --max-time 2 http://127.0.0.1:%PORT%/ && (start "" http://127.0.0.1:%PORT%/ & exit) || timeout /t 1 /nobreak >nul)"

echo Arena 18 is running at http://127.0.0.1:%PORT%
echo Closing this window stops it.
node "%CD%\node_modules\next\dist\bin\next" start -H 127.0.0.1 -p %PORT%
echo.
echo Arena 18 stopped.
pause
