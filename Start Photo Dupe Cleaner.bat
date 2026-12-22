@echo off
rem Run from a temporary copy so an update can safely replace this file.
if /i not "%~1"=="--run" (
  copy /y "%~f0" "%TEMP%\photo-dupe-cleaner-start.bat" >nul
  "%TEMP%\photo-dupe-cleaner-start.bat" --run "%~dp0"
  exit /b
)
cd /d "%~2"
title Photo Dupe Cleaner
if exist ".restart" del ".restart"

rem Put "Photo Dupe Cleaner" on the Desktop and in the Start menu so it is easy to find
set "PDC_DIR=%CD%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){ if($d){ $l=$s.CreateShortcut((Join-Path $d 'Photo Dupe Cleaner.lnk')); $l.TargetPath=(Join-Path $env:PDC_DIR 'Start Photo Dupe Cleaner.bat'); $l.WorkingDirectory=$env:PDC_DIR; $l.WindowStyle=7; $l.Description='Find duplicate photos and search your photos'; $l.Save() } }" >nul 2>nul

:start
set "OLDHEAD="
set "NEWHEAD="

rem Copies downloaded with git: get the latest version from GitHub
where git >nul 2>nul
if not errorlevel 1 if exist ".git" (
  echo Checking for updates...
  for /f %%i in ('git rev-parse HEAD') do set "OLDHEAD=%%i"
  git pull --ff-only
  if errorlevel 1 echo Could not update - starting the version you have.
  for /f %%i in ('git rev-parse HEAD') do set "NEWHEAD=%%i"
)

rem Copies downloaded as a ZIP: put in the update the app downloaded
if exist ".update-staging\package.json" (
  echo Installing update...
  robocopy ".update-staging" "." /E /XD node_modules .git /NFL /NDL /NJH /NJS /NP >nul
  rmdir /s /q ".update-staging"
)

if not exist node_modules (
  echo Installing - this takes a few minutes the first time...
  call npm install
) else if exist ".needs-install" (
  echo Update downloaded - refreshing dependencies...
  call npm install --no-audit --no-fund
) else if not "%OLDHEAD%"=="%NEWHEAD%" (
  echo Update downloaded - refreshing dependencies...
  call npm install --no-audit --no-fund
)
if exist ".needs-install" del ".needs-install"

call npm run dev

rem The app asked to restart (e.g. "Update ready - Restart")
if exist ".restart" (
  del ".restart"
  goto start
)
