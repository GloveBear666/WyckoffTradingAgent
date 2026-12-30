@echo off
chcp 65001 >nul
setlocal
title Wyckoff Self-Host (US Stocks & Crypto)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-windows.ps1" %*
if errorlevel 1 (
  echo.
  echo [Wyckoff] Launch exited with an error. Check messages above.
  pause
)
