@echo off
rem Double click this file to check and start MediForge for a demo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-demo.ps1" -Check %*
echo.
pause
