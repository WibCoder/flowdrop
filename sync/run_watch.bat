@echo off
chcp 65001 >nul
title Flow Sync Watcher
cd /d "%~dp0\.."
python sync\flow_sync.py --watch %*
pause
