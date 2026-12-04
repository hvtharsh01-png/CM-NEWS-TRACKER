@echo off
title CM News Tracker
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed on this server.
  echo Install the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
node server\index.js
pause
