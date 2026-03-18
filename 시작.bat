@echo off
cd /d "%~dp0"

for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr "LISTENING" ^| findstr ":3000"') do (
    taskkill /PID %%a /F >nul 2>&1
)

timeout /t 1 /nobreak >nul

echo Server: http://localhost:3000
echo.
node --watch server.js

pause
