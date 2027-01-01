@echo off
chcp 65001 >nul
setlocal
title Update Wyckoff Self-Host (Docker)
cd /d "%~dp0"

echo ==^> Wyckoff Self-Host Docker Update ^& Restart
echo Directory: %CD%
echo.

where docker >nul 2>&1
if errorlevel 1 (
  echo [Error] docker command not found. Please install Docker Desktop first.
  goto :fail
)

docker info >nul 2>&1
if errorlevel 1 (
  echo [Error] Docker is not running. Please start Docker Desktop and try again.
  goto :fail
)

echo ==^> [1/3] Pulling latest code (git pull --ff-only)...
git pull --ff-only
if errorlevel 1 (
  echo [Error] git pull failed. Check your network or local uncommitted edits. No local files were overwritten.
  goto :fail
)

echo.
echo ==^> [2/3] Rebuilding image and restarting container (docker compose up -d --build)...
docker compose up -d --build
if errorlevel 1 (
  echo [Error] Docker build or restart failed. Check messages above.
  goto :fail
)

echo.
echo ==^> [3/3] Container status:
docker compose ps

echo.
echo Done! Open http://127.0.0.1:8787 and press Ctrl+F5 to hard-refresh.
echo.
pause
exit /b 0

:fail
echo.
pause
exit /b 1
