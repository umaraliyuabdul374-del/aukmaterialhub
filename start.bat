@echo off
setlocal

set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%"

echo Starting Al-Qalam Hub at http://localhost:3000
npm start

pause
