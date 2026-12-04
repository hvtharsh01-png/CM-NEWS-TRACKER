@echo off
title CM News Tracker - health check
cd /d "%~dp0"
node server\doctor.js
pause
