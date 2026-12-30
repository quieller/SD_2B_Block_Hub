@echo off
setlocal
cd /d "%~dp0"
title 2BYTE - iLearnU
if not exist "server.json" (
  echo Extract the complete ZIP before opening Start.cmd.
  goto failed
)
if not exist ".venv\Scripts\python.exe" (
  echo Setting up the 2BYTE scraper on this PC...
  where py >nul 2>nul
  if errorlevel 1 (
    python -m venv .venv
  ) else (
    py -3 -m venv .venv
  )
)
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" goto missing
"%PY%" -c "import sys;sys.exit(sys.version_info < (3,11))"
if errorlevel 1 goto missing
"%PY%" -c "import playwright.async_api,win32crypt" >nul 2>nul
if errorlevel 1 (
  echo Installing Playwright and Windows key storage in the scraper folder...
  "%PY%" -m pip install "playwright>=1.40,<2" pywin32
  if errorlevel 1 goto failed
)
"%PY%" -X utf8 client.py
if errorlevel 1 goto failed
exit /b 0
:missing
echo Install Python 3.11 or newer for Windows, then reopen Start.cmd.
:failed
pause
exit /b 1
