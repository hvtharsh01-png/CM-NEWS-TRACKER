@echo off
rem Makes the tracker start with Windows and keeps it running in the background.
rem Right-click this file and choose "Run as administrator".
cd /d "%~dp0"
net session >nul 2>nul
if errorlevel 1 (
  echo Right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org first.
  pause
  exit /b 1
)
echo The tracker opens hundreds of outside websites, so it should run under a
echo normal Windows account with no administrator rights, created only for it.
echo.
set "ACCT="
set /p ACCT=Windows account to run it, for example %COMPUTERNAME%\tracker. Leave blank to use SYSTEM: 
if "%ACCT%"=="" goto system
icacls "%~dp0." /grant "%ACCT%:(OI)(CI)M" /T >nul
schtasks /Create /TN "CM News Tracker" /TR "\"%NODE%\" \"%~dp0server\index.js\"" /SC ONSTART /RU "%ACCT%" /RP * /F
goto created
:system
echo.
echo WARNING: SYSTEM has full control of this server. Change the task to a normal
echo account later: Task Scheduler, task "CM News Tracker", Properties, Change User.
schtasks /Create /TN "CM News Tracker" /TR "\"%NODE%\" \"%~dp0server\index.js\"" /SC ONSTART /RU SYSTEM /F
:created
if errorlevel 1 (
  echo The task could not be created.
  pause
  exit /b 1
)
schtasks /Run /TN "CM News Tracker"
echo.
echo Done. The tracker now starts with Windows. Open http://localhost:8080/ on this server.
echo The first password is in data\FIRST-RUN-PASSWORD.txt
pause
