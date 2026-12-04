@echo off
rem Stops the background tracker and removes it from Windows start-up. Run as administrator.
schtasks /End /TN "CM News Tracker" >nul 2>nul
schtasks /Delete /TN "CM News Tracker" /F
pause
