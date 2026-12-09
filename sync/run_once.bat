@echo off
chcp 65001 >nul
cd /d "%~dp0\.."
python sync\flow_sync.py %*
echo.
pause
