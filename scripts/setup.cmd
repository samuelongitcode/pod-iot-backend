@echo off
rem POD IoT installer for Windows: double-click, or run "scripts\setup.cmd -DemoData" etc. (options: see setup.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
echo.
pause
