@echo off
title CM News Tracker - self-test
cd /d "%~dp0"
node tests\run-tests.js
if errorlevel 1 goto end
node tests\ui-test.js
:end
pause
