@echo off
cd /d "%~dp0"

rem Get the latest version from GitHub first (only for copies downloaded with git)
set "OLDHEAD="
set "NEWHEAD="
where git >nul 2>nul
if not errorlevel 1 if exist ".git" (
  echo Checking for updates...
  for /f %%i in ('git rev-parse HEAD') do set "OLDHEAD=%%i"
  git pull --ff-only
  if errorlevel 1 echo Could not update - starting the version you have.
  for /f %%i in ('git rev-parse HEAD') do set "NEWHEAD=%%i"
)

if not exist node_modules (
  echo Installing dependencies...
  call npm install
) else if not "%OLDHEAD%"=="%NEWHEAD%" (
  echo Update downloaded - refreshing dependencies...
  call npm install --no-audit --no-fund
)

call npm run dev
