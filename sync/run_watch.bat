@echo off
chcp 65001 >nul
title FlowDrop Sync Watcher
cd /d "%~dp0\.."
python sync\flow_sync.py --watch %*
pause
